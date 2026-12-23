//! OAuth 2.1 and OpenID Connect: how an app's server signs its users in.
//!
//! The app sends the user to `/oauth/authorize` with PKCE; the hosted pages
//! sign them in; the app's server swaps the code at `/oauth/token` for a
//! 60-second access token and a refresh token, and checks access tokens
//! locally against `/.well-known/jwks.json`. The client id is the app id.

use axum::extract::{OriginalUri, Path, Query, State as AxState};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use axum_extra::extract::CookieJar;
use base64::Engine;
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::apps::{self, App, TwoFactor};
use crate::error::{ApiError, ApiResult};
use crate::html::{self, q};
use crate::providers::Provider;
use crate::ratelimit::MINUTE;
use crate::routes::hosted::current_session;
use crate::sessions::{self, Session};
use crate::steps::{self, Stage};
use crate::users::{self, User};
use crate::{Client, HostApp, State, audit, claims, crypto, guests, keys, organizations};

pub const ACCESS_TOKEN_SECONDS: i64 = 60;
const ID_TOKEN_SECONDS: i64 = 3600;

pub fn router() -> Router<State> {
    Router::new()
        .route("/.well-known/openid-configuration", get(discovery))
        .route("/.well-known/jwks.json", get(jwks))
        .route("/oauth/authorize", get(authorize))
        .route("/oauth/token", post(token))
        .route("/oauth/revoke", post(revoke))
        .route("/oauth/userinfo", get(userinfo))
        .route("/v1/flow/tokens/{name}", post(template_token))
}

/// Lets a single-page app call the token, revoke and userinfo endpoints, and
/// the ones behind its own sign-in form and profile, from its own site. The
/// discovery document and public keys are open to anyone.
pub async fn browser_access(
    HostApp(app): HostApp,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let path = request.uri().path();
    let public = path.starts_with("/.well-known/");
    let api = matches!(path, "/oauth/token" | "/oauth/revoke" | "/oauth/userinfo")
        || path.starts_with(super::embedded::BASE)
        || path == "/v1/me"
        || path.starts_with("/v1/me/");
    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let allowed = match &origin {
        Some(_) if public => Some(HeaderValue::from_static("*")),
        Some(origin) if api && apps::browser_origin_allowed(&app, origin) => {
            HeaderValue::from_str(origin).ok()
        }
        _ => None,
    };
    let preflight = request.method() == axum::http::Method::OPTIONS
        && request
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut response = if preflight && (public || api) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        next.run(request).await
    };
    let headers = response.headers_mut();
    if public || api {
        headers.append(header::VARY, HeaderValue::from_static("origin"));
    }
    if let Some(allowed) = allowed {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, allowed);
        if preflight {
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST"),
            );
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static(
                    "authorization, content-type, x-multivrs-session, x-multivrs-proof, \
                     x-multivrs-browser, x-multivrs-return-to",
                ),
            );
            headers.insert(
                header::ACCESS_CONTROL_MAX_AGE,
                HeaderValue::from_static("600"),
            );
        }
    }
    response
}

async fn discovery(AxState(state): AxState<State>, HostApp(app): HostApp) -> Json<Value> {
    let issuer = app.origin(&state.config);
    Json(json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/oauth/authorize"),
        "token_endpoint": format!("{issuer}/oauth/token"),
        "userinfo_endpoint": format!("{issuer}/oauth/userinfo"),
        "jwks_uri": format!("{issuer}/.well-known/jwks.json"),
        "revocation_endpoint": format!("{issuer}/oauth/revoke"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["ES256"],
        "scopes_supported": ["openid", "email", "profile"],
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post", "none"],
        "claims_supported": ["sub", "sid", "email", "email_verified", "name", "picture", "preferred_username"],
    }))
}

async fn jwks(AxState(state): AxState<State>, HostApp(app): HostApp) -> ApiResult<Response> {
    let body = keys::jwks(&state.db, &app.id).await?;
    let mut response = Json(body).into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=300"),
    );
    Ok(response)
}

#[derive(Deserialize)]
struct AuthorizeParams {
    response_type: Option<String>,
    client_id: Option<String>,
    redirect_uri: Option<String>,
    state: Option<String>,
    code_challenge: Option<String>,
    code_challenge_method: Option<String>,
    scope: Option<String>,
    nonce: Option<String>,
    prompt: Option<String>,
    /// `sign_up` opens the sign-up page instead of sign-in.
    screen_hint: Option<String>,
    /// `google`, or another provider, goes straight there, for a button in the app's own
    /// form. Nobody sees a page of ours on the way.
    provider: Option<String>,
    /// They chose to go on without an account.
    as_guest: Option<String>,
    /// The guest they are inside the app, who is about to get an account.
    guest_token: Option<String>,
    /// Why that didn't work, on the way back to the app.
    provider_error: Option<String>,
}

/// Marks a return address whose sign-in began on a form inside the app.
const FROM_APP: &str = "from_app=1";

pub(super) fn came_from_app(return_to: &str) -> bool {
    return_to.starts_with("/oauth/authorize?") && return_to.ends_with(FROM_APP)
}

/// A sign-in that finishes inside the app: back to it with whatever step is
/// left, instead of a page of ours.
pub(super) struct InApp {
    redirect_uri: String,
    state: String,
    issuer: String,
    /// Only who holds the other half may pick the sign-in up.
    pub challenge: String,
}

/// Set when the form that sent them can finish by itself. Anyone can write a
/// return address into a link, so everything in it is checked here again.
pub(super) fn in_app(state: &State, app: &App, return_to: &str) -> Option<InApp> {
    if !came_from_app(return_to) {
        return None;
    }
    let (_, query) = return_to.split_once('?')?;
    let find = |name: &str| {
        url::form_urlencoded::parse(query.as_bytes())
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    let redirect_uri = find("redirect_uri")?;
    let ours = find("in_app").as_deref() == Some("1")
        && find("client_id").as_deref() == Some(app.id.as_str())
        && find("code_challenge_method").as_deref() == Some("S256")
        && apps::redirect_allowed(app, &redirect_uri);
    ours.then_some(InApp {
        redirect_uri,
        state: find("state").unwrap_or_default(),
        issuer: app.origin(&state.config),
        challenge: find("code_challenge").filter(|challenge| !challenge.is_empty())?,
    })
}

impl InApp {
    pub(super) fn back(&self, name: &str, value: &str) -> Response {
        redirect_with(
            &self.redirect_uri,
            &[(name, value), ("state", &self.state), ("iss", &self.issuer)],
        )
    }
}

fn redirect_with(redirect_uri: &str, pairs: &[(&str, &str)]) -> Response {
    let mut url = match url::Url::parse(redirect_uri) {
        Ok(url) => url,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                html::plain_error("Invalid link", "The redirect address is not valid."),
            )
                .into_response();
        }
    };
    {
        let mut query = url.query_pairs_mut();
        for (key, value) in pairs {
            query.append_pair(key, value);
        }
    }
    Redirect::to(url.as_str()).into_response()
}

async fn authorize(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    OriginalUri(uri): OriginalUri,
    client: Client,
    jar: CookieJar,
    Query(params): Query<AuthorizeParams>,
) -> Response {
    let bad = |message: &str| {
        (
            StatusCode::BAD_REQUEST,
            html::plain_error("Can't sign in", message),
        )
            .into_response()
    };
    // Until the client and redirect URL check out, errors stay on this page.
    if params.client_id.as_deref() != Some(app.id.as_str()) {
        return bad("This sign-in link is for a different app.");
    }
    let Some(redirect_uri) = params.redirect_uri.as_deref() else {
        return bad("This sign-in link has no return address.");
    };
    if !apps::redirect_allowed(&app, redirect_uri) {
        return bad("This app has not allowed that return address.");
    }
    let state_param = params.state.as_deref().unwrap_or("");
    let fail =
        |error: &str| redirect_with(redirect_uri, &[("error", error), ("state", state_param)]);
    if params.response_type.as_deref() != Some("code") {
        return fail("unsupported_response_type");
    }
    if params.code_challenge.is_some() && params.code_challenge_method.as_deref() != Some("S256") {
        return fail("invalid_request");
    }

    if let Some(reason) = params.provider_error.as_deref() {
        let reason: String = reason.chars().take(200).collect();
        return redirect_with(
            redirect_uri,
            &[
                ("error", "access_denied"),
                ("error_description", &reason),
                ("state", state_param),
            ],
        );
    }
    if let Some(name) = params.provider.as_deref() {
        let Some(provider) = Provider::usable(&app, name) else {
            return fail("access_denied");
        };
        // Back here afterwards, without asking for the provider again.
        let rest: String = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(
                url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
                    .filter(|(key, _)| !matches!(&**key, "provider" | "prompt" | "from_app")),
            )
            .finish();
        let resume = format!("/oauth/authorize?{rest}&{FROM_APP}");
        let start = format!("/oauth/{}/start?return_to={}", provider.id(), q(&resume));
        return Redirect::to(&start).into_response();
    }

    let force_login = params.prompt.as_deref() == Some("login");
    // Asked without showing anyone anything, as a second site of the same app
    // does to see whether they're signed in.
    let silent = params.prompt.as_deref() == Some("none");
    let session = match current_session(&state, &app, &jar).await {
        // A guest who comes to sign in wants an account, not to stay a guest.
        Ok(Some((_, user))) if user.guest && params.as_guest.is_none() && !silent => None,
        Ok(found) if !force_login => found,
        Ok(_) => None,
        Err(error) => {
            tracing::error!(?error, "authorize session lookup");
            return fail("server_error");
        }
    };
    // Back here after signing in, without the prompt that forced it.
    let resume = uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/oauth/authorize")
        .replace("&prompt=login", "")
        .replace("prompt=login&", "")
        .replace("?prompt=login", "?");
    let Some((session, mut user)) = session else {
        if silent {
            return fail("login_required");
        }
        let screen = if params.screen_hint.as_deref() == Some("sign_up") {
            "/sign-up"
        } else {
            "/sign-in"
        };
        return Redirect::to(&format!("{screen}?return_to={}", q(&resume))).into_response();
    };

    if let Some(token) = params
        .guest_token
        .as_deref()
        .filter(|_| !user.guest && session.actor.is_none())
    {
        let joined = async {
            anyhow::Ok(
                match steps::spend(&state, &app, Stage::Guest, token).await? {
                    Some(guest) => {
                        guests::join(&state, &app, &client, &guest.user_id, user.clone()).await?
                    }
                    None => user.clone(),
                },
            )
        };
        match joined.await {
            Ok(now) => user = now,
            Err(error) => {
                tracing::error!(?error, "guest join");
                return fail("server_error");
            }
        }
    }

    if session.actor.is_none() && app.needs_terms(&user) {
        if silent {
            return fail("interaction_required");
        }
        return Redirect::to(&format!("/account/terms?return_to={}", q(&resume))).into_response();
    }

    if app.settings.two_factor == TwoFactor::Required && !session.two_factor && !user.guest {
        if silent {
            return fail("interaction_required");
        }
        return Redirect::to(&format!("/account/two-factor?return_to={}", q(&resume)))
            .into_response();
    }

    let scope = params.scope.as_deref().unwrap_or("openid email profile");
    match sessions::create_code(
        &state.db,
        &app.id,
        &session.id,
        redirect_uri,
        params.code_challenge.as_deref(),
        scope,
        params.nonce.as_deref(),
    )
    .await
    {
        Ok(code) => redirect_with(
            redirect_uri,
            &[
                ("code", &code),
                ("state", state_param),
                ("iss", &app.origin(&state.config)),
            ],
        ),
        Err(error) => {
            tracing::error!(?error, "create code");
            fail("server_error")
        }
    }
}

#[derive(Deserialize)]
struct TokenParams {
    grant_type: Option<String>,
    code: Option<String>,
    redirect_uri: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
}

/// Is the caller this app's server (secret key), or a public client?
/// A secret that does not belong to this app is refused outright.
async fn client_auth(
    state: &State,
    app: &App,
    headers: &HeaderMap,
    params: &TokenParams,
) -> ApiResult<bool> {
    let mut client_id = params.client_id.clone();
    let mut secret = params.client_secret.clone();
    if let Some(basic) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Basic "))
    {
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(basic.trim())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .ok_or_else(|| {
                ApiError::OAuth("invalid_client", "Malformed basic credentials.".into())
            })?;
        let (id, pass) = decoded.split_once(':').ok_or_else(|| {
            ApiError::OAuth("invalid_client", "Malformed basic credentials.".into())
        })?;
        client_id = Some(id.to_string());
        secret = Some(pass.to_string());
    }
    if client_id.as_deref().is_some_and(|id| id != app.id) {
        return Err(ApiError::OAuth("invalid_client", "Unknown client.".into()));
    }
    match secret {
        Some(secret) => match apps::by_key(&state.db, "secret", &secret).await? {
            Some(owner) if owner.id == app.id => Ok(true),
            _ => Err(ApiError::OAuth(
                "invalid_client",
                "Client authentication failed.".into(),
            )),
        },
        None if client_id.is_some() => Ok(false),
        None => Err(ApiError::OAuth(
            "invalid_client",
            "Client id is required.".into(),
        )),
    }
}

async fn token(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    headers: HeaderMap,
    Form(params): Form<TokenParams>,
) -> ApiResult<Response> {
    if !state
        .limiter
        .allow(&format!("token:{}", client.key()), 600, MINUTE)
    {
        return Err(ApiError::TooManyRequests);
    }
    let confidential = client_auth(&state, &app, &headers, &params).await?;
    // The next refresh token, when the one just used was good for one refresh.
    let mut next_refresh: Option<String> = None;
    let invalid_grant = |message: &str| ApiError::OAuth("invalid_grant", message.to_string());

    let (session, scope, nonce, refresh_token) = match params.grant_type.as_deref() {
        Some("authorization_code") => {
            let code = params
                .code
                .as_deref()
                .ok_or_else(|| invalid_grant("Code is missing."))?;
            let grant = sessions::consume_code(&state.db, &app.id, code)
                .await?
                .ok_or_else(|| invalid_grant("Code is invalid, expired or already used."))?;
            if params.redirect_uri.as_deref() != Some(grant.redirect_uri.as_str()) {
                return Err(invalid_grant("Redirect URI does not match."));
            }
            match (&grant.code_challenge, params.code_verifier.as_deref()) {
                (Some(challenge), Some(verifier)) => {
                    if !crypto::equal(
                        crypto::pkce_challenge(verifier).as_bytes(),
                        challenge.as_bytes(),
                    ) {
                        return Err(invalid_grant("Code verifier does not match."));
                    }
                }
                (Some(_), None) => return Err(invalid_grant("Code verifier is required.")),
                (None, _) if !confidential => {
                    return Err(invalid_grant("Public clients must use PKCE."));
                }
                (None, _) => {}
            }
            let session = sessions::by_id(&state.db, &app.id, &grant.session_id)
                .await?
                .ok_or_else(|| invalid_grant("The session has ended."))?;
            // A browser can't keep a refresh token as safely as a server, so
            // the one it gets changes on every use.
            let rotates = !confidential && headers.contains_key(header::ORIGIN);
            let refresh =
                sessions::create_refresh_token(&state.db, &app.id, &session.id, rotates).await?;
            (session, grant.scope, grant.nonce, Some(refresh))
        }
        Some("refresh_token") => {
            let token = params
                .refresh_token
                .as_deref()
                .ok_or_else(|| invalid_grant("Refresh token is missing."))?;
            let (session_id, rotates) = match sessions::use_refresh_token(&state.db, &app.id, token)
                .await?
            {
                sessions::RefreshUse::Live {
                    session_id,
                    rotates,
                } => (session_id, rotates),
                sessions::RefreshUse::Reused { session_id } => {
                    // Someone else has a copy of this token: end the session
                    // for both of them.
                    if let Some(session) = sessions::by_id(&state.db, &app.id, &session_id).await? {
                        sessions::revoke(&state.db, &app.id, &session_id).await?;
                        audit::log(
                            &state.db,
                            &app.id,
                            Some(&session.user_id),
                            "session.revoked",
                            &client,
                            json!({ "session_id": session_id, "reason": "refresh_token_reused" }),
                        )
                        .await;
                    }
                    return Err(invalid_grant("The session has ended."));
                }
                sessions::RefreshUse::Unknown => {
                    return Err(invalid_grant("The session has ended."));
                }
            };
            let session = sessions::by_id(&state.db, &app.id, &session_id)
                .await?
                .ok_or_else(|| invalid_grant("The session has ended."))?;
            if rotates {
                next_refresh = Some(
                    sessions::create_refresh_token(&state.db, &app.id, &session.id, true).await?,
                );
            }
            (session, String::new(), None, None)
        }
        _ => {
            return Err(ApiError::OAuth(
                "unsupported_grant_type",
                "Use authorization_code or refresh_token.".into(),
            ));
        }
    };

    let user = users::by_id(&state.db, &app.id, &session.user_id)
        .await?
        .ok_or_else(|| invalid_grant("The user no longer exists."))?;
    if user.banned {
        sessions::revoke(&state.db, &app.id, &session.id).await?;
        return Err(invalid_grant("This account can't sign in."));
    }
    sessions::touch(&state.db, &app, &session.id).await?;

    let access_token = access_token(&state, &app, &session, &user).await?;
    let mut body = json!({
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": ACCESS_TOKEN_SECONDS,
    });
    if let Some(next) = next_refresh {
        body["refresh_token"] = json!(next);
    }
    if let Some(refresh) = refresh_token {
        body["refresh_token"] = json!(refresh);
        body["scope"] = json!(scope);
        if scope.split(' ').any(|s| s == "openid") {
            body["id_token"] =
                json!(id_token(&state, &app, &session, &user, nonce.as_deref()).await?);
        }
        audit::log(
            &state.db,
            &app.id,
            Some(&user.id),
            "token.issued",
            &client,
            json!({ "session_id": session.id }),
        )
        .await;
    }
    let mut response = Json(body).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

/// Say who it really is, the way RFC 8693 does.
fn acted(token: &mut Value, session: &Session) {
    if let Some(actor) = &session.actor {
        token["act"] = json!({ "sub": actor });
    }
}

pub async fn access_token(
    state: &State,
    app: &App,
    session: &Session,
    user: &User,
) -> anyhow::Result<String> {
    let now = Utc::now().timestamp();
    let mut token = json!({
            "iss": app.origin(&state.config),
            "sub": session.user_id,
            "aud": app.id,
            "sid": session.id,
            "iat": now,
            "nbf": now - 5,
            "exp": now + ACCESS_TOKEN_SECONDS,
            "jti": crypto::random_token(12),
    });
    acted(&mut token, session);
    if user.guest {
        token["guest"] = json!(true);
    }
    let working_in = session.organization_id.as_deref();
    let org = organizations::active(&state.db, app, &user.id, working_in).await?;
    if let Some(org) = &org {
        token["org"] = organizations::claim(app, org);
    }
    let own = &app.settings.claims;
    claims::add(&mut token, own, app, session, user, org.as_ref());
    keys::sign(&state.db, &app.id, &state.config.encryption_key, &token).await
}

/// Whose access token this is, while their session lasts.
pub async fn bearer(state: &State, app: &App, headers: &HeaderMap) -> ApiResult<(Session, User)> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or(ApiError::Unauthorized)?;
    let claims = check_access_token(state, app, token).await?;
    let session_id = claims["sid"].as_str().ok_or(ApiError::Unauthorized)?;
    let session = sessions::by_id(&state.db, &app.id, session_id)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let user = users::by_id(&state.db, &app.id, &session.user_id)
        .await?
        .filter(|user| !user.banned)
        .ok_or(ApiError::Unauthorized)?;
    Ok((session, user))
}

/// A token for another service, made the way the app's template says. That
/// service checks it with the same public keys.
async fn template_token(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let (session, user) = bearer(&state, &app, &headers).await?;
    let template = app
        .settings
        .token_templates
        .iter()
        .find(|template| template.name == name)
        .ok_or(ApiError::NotFound)?;
    let now = Utc::now().timestamp();
    let mut token = json!({
        "iss": app.origin(&state.config),
        "sub": user.id,
        "aud": template.audience,
        "iat": now,
        "nbf": now - 5,
        "exp": now + template.seconds,
        "jti": crypto::random_token(12),
    });
    acted(&mut token, &session);
    let working_in = session.organization_id.as_deref();
    let org = organizations::active(&state.db, &app, &user.id, working_in).await?;
    let own = &template.claims;
    claims::add(&mut token, own, &app, &session, &user, org.as_ref());
    let token = keys::sign(&state.db, &app.id, &state.config.encryption_key, &token).await?;
    Ok(Json(
        json!({ "token": token, "expires_in": template.seconds }),
    ))
}

async fn id_token(
    state: &State,
    app: &App,
    session: &Session,
    user: &User,
    nonce: Option<&str>,
) -> anyhow::Result<String> {
    let now = Utc::now().timestamp();
    let mut claims = json!({
        "iss": app.origin(&state.config),
        "sub": user.id,
        "aud": app.id,
        "sid": session.id,
        "iat": now,
        "exp": now + ID_TOKEN_SECONDS,
        "auth_time": session.created_at.timestamp(),
        "email": user.email,
        "email_verified": user.email_verified,
        "name": user.name,
        "picture": user.image_url,
        "preferred_username": user.username,
    });
    acted(&mut claims, session);
    if let Some(nonce) = nonce {
        claims["nonce"] = json!(nonce);
    }
    keys::sign(&state.db, &app.id, &state.config.encryption_key, &claims).await
}

#[derive(Deserialize)]
struct RevokeParams {
    token: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
}

/// Revoking a refresh token signs that session out everywhere it is used.
async fn revoke(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    headers: HeaderMap,
    Form(params): Form<RevokeParams>,
) -> ApiResult<StatusCode> {
    let auth = TokenParams {
        grant_type: None,
        code: None,
        redirect_uri: None,
        code_verifier: None,
        refresh_token: None,
        client_id: params.client_id,
        client_secret: params.client_secret,
    };
    client_auth(&state, &app, &headers, &auth).await?;
    if let Some(token) = params.token.as_deref()
        && let Some(session) = sessions::by_refresh_token(&state.db, &app.id, token).await?
    {
        sessions::revoke(&state.db, &app.id, &session.id).await?;
        audit::log(
            &state.db,
            &app.id,
            Some(&session.user_id),
            "session.revoked",
            &client,
            json!({ "session_id": session.id, "by": "app" }),
        )
        .await;
    }
    // RFC 7009: unknown tokens are not an error.
    Ok(StatusCode::OK)
}

/// Check one of this app's access tokens: signature, issuer, audience, expiry.
pub async fn check_access_token(state: &State, app: &App, token: &str) -> ApiResult<Value> {
    let jwks = keys::jwks(&state.db, &app.id).await?;
    let claims = keys::verify(token, &jwks).map_err(|_| ApiError::Unauthorized)?;
    let now = Utc::now().timestamp();
    let valid = claims["iss"] == json!(app.origin(&state.config))
        && claims["aud"] == json!(app.id)
        && claims["exp"].as_i64().is_some_and(|exp| exp > now)
        && claims["nbf"].as_i64().is_none_or(|nbf| nbf <= now + 5);
    if valid {
        Ok(claims)
    } else {
        Err(ApiError::Unauthorized)
    }
}

async fn userinfo(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let (_, user) = bearer(&state, &app, &headers).await?;
    Ok(Json(json!({
        "sub": user.id,
        "email": user.email,
        "email_verified": user.email_verified,
        "name": user.name,
        "picture": user.image_url,
        "preferred_username": user.username,
        "guest": user.guest,
    })))
}
