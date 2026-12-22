//! Signing in with an account from somewhere else: out to the provider, back
//! again, and proving an email address when the provider doesn't vouch for one.

use axum::extract::{Path, Query, RawQuery, State as AxState};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum::{Form, Router};
use axum_extra::extract::CookieJar;
use axum_extra::extract::cookie::{Cookie, SameSite};
use serde::Deserialize;
use serde_json::{Value, json};

use super::account::sign_in_again;
use super::hosted::{
    csrf, csrf_failed, csrf_ok, current_session, finish_sign_in, safe_return, server_error,
    with_jar,
};
use crate::apps::App;
use crate::html::{self, q};
use crate::providers::{self, Profile, Provider};
use crate::steps::{self, Context, Entered, Stage};
use crate::users::{self, normalize_email};
use crate::views::{self, CodeFor, Ctx};
use crate::{Client, HostApp, State, audit, crypto};

/// Ties a sign-in to the browser that started it.
const OAUTH_COOKIE: &str = "__mv_oauth";
/// Who a provider said this is, while they prove an email address.
const PROFILE_COOKIE: &str = "__mv_profile";

pub fn router() -> Router<State> {
    Router::new()
        .route("/oauth/{provider}/start", get(start))
        .route("/oauth/{provider}/callback", get(callback).post(posted))
        .route("/shared/{provider}/callback", get(shared_callback))
        .route("/account/connect", get(connect_page).post(connect))
        .route("/sign-in/email", get(email_page).post(email))
        .route("/sign-in/email/code", get(code_page).post(code))
}

#[derive(Deserialize)]
struct StartParams {
    return_to: Option<String>,
    link: Option<String>,
}

async fn start(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Path(name): Path<String>,
    Query(params): Query<StartParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let Some(provider) = Provider::usable(&app, &name) else {
        return (
            StatusCode::NOT_FOUND,
            html::plain_error(
                "Not available",
                "That sign-in method is not turned on for this app.",
            ),
        )
            .into_response();
    };
    let link_user_id = if params.link.is_some() {
        match current_session(&state, &app, &jar).await {
            // A new way in outlives the session that added it, so only someone
            // who has just signed in may add one.
            Ok(Some((_, user))) if user.guest => {
                return Redirect::to(&format!("/sign-up?return_to={}", q("/account")))
                    .into_response();
            }
            Ok(Some((session, _))) if !session.is_recent() => {
                return sign_in_again("Sign in again to connect another account.");
            }
            Ok(Some((_, user))) => Some(user.id),
            Ok(None) => {
                return Redirect::to(&format!("/sign-in?return_to={}", q("/account")))
                    .into_response();
            }
            Err(error) => return server_error(error),
        }
    } else {
        None
    };
    leave(&state, &app, jar, &provider, &return_to, link_user_id).await
}

/// Off to the provider, to come back to `return_to`.
async fn leave(
    state: &State,
    app: &App,
    jar: CookieJar,
    provider: &Provider,
    return_to: &str,
    link_user_id: Option<String>,
) -> Response {
    let connection = match providers::connection(state, app, provider).await {
        Ok(Some(connection)) => connection,
        Ok(None) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                html::plain_error("Not set up", "This sign-in method has no credentials yet."),
            )
                .into_response();
        }
        Err(error) => return server_error(error),
    };
    let state_param = crypto::random_token(32);
    let verifier = crypto::random_token(48);
    let to = match providers::authorize_url(
        state,
        provider,
        &connection,
        &state_param,
        &crypto::pkce_challenge(&verifier),
    ) {
        Ok(to) => to,
        Err(error) => return server_error(error),
    };
    let saved = sqlx::query(
        "INSERT INTO oauth_states (state_hash, app_id, provider, code_verifier, return_to, link_user_id, origin, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '10 minutes')",
    )
    .bind(crypto::sha256(state_param.as_bytes()))
    .bind(&app.id)
    .bind(provider.id())
    .bind(&verifier)
    .bind(return_to)
    .bind(link_user_id)
    .bind(app.origin(&state.config))
    .execute(&state.db)
    .await;
    if let Err(error) = saved {
        return server_error(error.into());
    }
    let binding = Cookie::build((OAUTH_COOKIE, state_param))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Lax)
        .path("/oauth")
        .max_age(time::Duration::minutes(10))
        .build();
    (jar.add(binding), Redirect::to(&to)).into_response()
}

#[derive(Deserialize)]
struct CallbackParams {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    /// Apple's, the first time someone signs in: their name, as JSON.
    user: Option<String>,
}

/// Apple posts its answer from its own page, and browsers leave our cookies
/// out of that. Coming round again as an ordinary visit brings them back.
async fn posted(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    Path(name): Path<String>,
    Form(params): Form<CallbackParams>,
) -> Response {
    let state_param = params.state.as_deref().unwrap_or("");
    let person: Value = params
        .user
        .as_deref()
        .and_then(|user| serde_json::from_str(user).ok())
        .unwrap_or(Value::Null);
    let full: Vec<&str> = ["firstName", "lastName"]
        .iter()
        .filter_map(|part| person["name"][*part].as_str())
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if !full.is_empty() {
        let full: String = full.join(" ").chars().take(100).collect();
        let kept =
            sqlx::query("UPDATE oauth_states SET name = $3 WHERE state_hash = $1 AND app_id = $2")
                .bind(crypto::sha256(state_param.as_bytes()))
                .bind(&app.id)
                .bind(full)
                .execute(&state.db)
                .await;
        if let Err(error) = kept {
            tracing::warn!(?error, "keep name from provider");
        }
    }
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("state", state_param);
    if let Some(code) = &params.code {
        query.append_pair("code", code);
    }
    if let Some(error) = &params.error {
        query.append_pair("error", error);
    }
    Redirect::to(&format!("/oauth/{}/callback?{}", q(&name), query.finish())).into_response()
}

/// Where our own credentials send people back, for every app. Only the app
/// that started the sign-in hears the answer, and it still checks that the
/// browser is the one that asked.
async fn shared_callback(
    AxState(state): AxState<State>,
    Path(name): Path<String>,
    RawQuery(query): RawQuery,
    Query(params): Query<CallbackParams>,
) -> Response {
    let lost = || {
        (
            StatusCode::BAD_REQUEST,
            html::plain_error(
                "Sign-in was interrupted",
                "It took too long or was already used. Go back to the app and try again.",
            ),
        )
            .into_response()
    };
    let (Some(provider), Some(state_param)) = (Provider::known(&name), &params.state) else {
        return lost();
    };
    let origin: Result<Option<(String, Option<String>)>, _> = sqlx::query_as(
        "SELECT a.slug, s.origin FROM oauth_states s JOIN apps a ON a.id = s.app_id \
         WHERE s.state_hash = $1 AND s.provider = $2 AND s.expires_at > now()",
    )
    .bind(crypto::sha256(state_param.as_bytes()))
    .bind(provider.id())
    .fetch_optional(&state.db)
    .await;
    match origin {
        Ok(Some((slug, origin))) => Redirect::to(&format!(
            "{}/oauth/{}/callback?{}",
            origin.unwrap_or_else(|| state.config.app_origin(&slug)),
            provider.id(),
            query.unwrap_or_default()
        ))
        .into_response(),
        Ok(None) => lost(),
        Err(error) => server_error(error.into()),
    }
}

fn page_in_app(return_to: &str) -> Option<url::Url> {
    url::Url::parse(return_to).ok()
}

#[derive(Deserialize)]
struct ConnectParams {
    #[serde(default)]
    token: String,
}

/// Someone in the app asked to connect a provider. This page says whose
/// account it's for: a link from a stranger mustn't connect your Google
/// account to theirs without a word.
async fn connect_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<ConnectParams>,
) -> Response {
    let found = async {
        let Some(held) = steps::held(&state, &app, Stage::Connect, &params.token).await? else {
            return Ok(None);
        };
        let user = users::by_id(&state.db, &app.id, &held.user_id).await?;
        anyhow::Ok(user.zip(Provider::usable(&app, &held.method)))
    };
    let (user, provider) = match found.await {
        Ok(Some(found)) => found,
        Ok(None) => return connect_expired(),
        Err(error) => return server_error(error),
    };
    let (jar, csrf) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &csrf,
        return_to: "/account",
    };
    let who = user.email.as_deref().or(user.username.as_deref());
    let page = views::connect(&ctx, &provider, &params.token, who.unwrap_or(&user.id));
    with_jar(jar, page)
}

fn connect_expired() -> Response {
    let message = "It took too long or was already used. Go back to the app and try again.";
    (
        StatusCode::BAD_REQUEST,
        html::plain_error("Start again", message),
    )
        .into_response()
}

#[derive(Deserialize)]
struct ConnectForm {
    csrf: String,
    token: String,
}

async fn connect(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Form(form): Form<ConnectForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let held = match steps::spend(&state, &app, Stage::Connect, &form.token).await {
        Ok(Some(held)) => held,
        Ok(None) => return connect_expired(),
        Err(error) => return server_error(error.into()),
    };
    let Some(provider) = Provider::usable(&app, &held.method) else {
        return connect_expired();
    };
    let user_id = Some(held.user_id);
    leave(&state, &app, jar, &provider, &held.return_to, user_id).await
}

/// Back to where a sign-in began, saying why it didn't work.
fn failed(return_to: &str, message: &str) -> Response {
    // Started from a form inside the app itself: that's where a failure belongs.
    let to = if let Some(mut url) = page_in_app(return_to) {
        url.query_pairs_mut().append_pair("connect_error", message);
        url.to_string()
    } else if super::oidc::came_from_app(return_to) {
        format!("{return_to}&provider_error={}", q(message))
    } else {
        format!("/sign-in?error={}", q(message))
    };
    Redirect::to(&to).into_response()
}

async fn callback(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Path(name): Path<String>,
    Query(params): Query<CallbackParams>,
) -> Response {
    let Some(provider) = Provider::usable(&app, &name) else {
        return Redirect::to("/sign-in").into_response();
    };
    let fail = |message: &str| failed("", message);
    let Some(state_param) = params.state.as_deref() else {
        return fail("Sign-in was interrupted. Try again.");
    };
    // Only the browser that started this sign-in may finish it.
    let started_here = jar
        .get(OAUTH_COOKIE)
        .is_some_and(|cookie| crypto::equal(cookie.value().as_bytes(), state_param.as_bytes()));
    if !started_here {
        return fail("Sign-in was interrupted. Try again.");
    }
    let jar = jar.add(
        Cookie::build((OAUTH_COOKIE, ""))
            .path("/oauth")
            .max_age(time::Duration::ZERO)
            .build(),
    );
    let saved: Option<(String, String, Option<String>, Option<String>)> = match sqlx::query_as(
        "DELETE FROM oauth_states WHERE state_hash = $1 AND app_id = $2 AND provider = $3 AND expires_at > now() \
         RETURNING code_verifier, return_to, link_user_id, name",
    )
    .bind(crypto::sha256(state_param.as_bytes()))
    .bind(&app.id)
    .bind(provider.id())
    .fetch_optional(&state.db)
    .await
    {
        Ok(saved) => saved,
        Err(error) => return server_error(error.into()),
    };
    let Some((verifier, return_to, link_user_id, name)) = saved else {
        return fail("Sign-in took too long or was already used. Try again.");
    };
    let fail = |message: &str| failed(&return_to, message);
    if params.error.is_some() {
        return fail(&format!("{} sign-in was cancelled.", provider.label()));
    }
    let Some(code) = params.code.as_deref() else {
        return fail("Sign-in was interrupted. Try again.");
    };
    let connection = match providers::connection(&state, &app, &provider).await {
        Ok(Some(connection)) => connection,
        Ok(None) => return fail("This sign-in method is not set up."),
        Err(error) => return server_error(error),
    };
    let mut profile =
        match providers::profile(&state, &provider, &connection, code, &verifier).await {
            Ok(profile) => profile,
            Err(error) => {
                tracing::warn!(?error, provider = provider.id(), "provider sign-in failed");
                return fail(&format!(
                    "{} didn't confirm the sign-in. Try again.",
                    provider.label()
                ));
            }
        };
    profile.name = profile.name.or(name);
    if let Some(user_id) = link_user_id {
        return link(
            &state, &app, &client, &provider, &profile, &user_id, &return_to,
        )
        .await;
    }
    let verified = profile
        .email
        .as_deref()
        .filter(|_| profile.email_verified)
        .and_then(normalize_email);
    match steps::enter(&state, &app, &client, &provider, &profile, verified).await {
        Ok(entered) => arrive(&state, &app, jar, &client, &provider, entered, &return_to).await,
        Err(error) => server_error(error),
    }
}

/// Send someone on, now we know who the provider says they are.
async fn arrive(
    state: &State,
    app: &App,
    jar: CookieJar,
    client: &Client,
    provider: &Provider,
    entered: Entered,
    return_to: &str,
) -> Response {
    match entered {
        Entered::In(user) => {
            finish_sign_in(state, app, jar, client, &user, provider.id(), return_to).await
        }
        Entered::Waiting => super::waitlist::joined(return_to),
        Entered::Refused(reason) => failed(return_to, reason),
        Entered::NeedsEmail(profile) => {
            let token = crypto::random_token(32);
            let saved = sqlx::query(
                "INSERT INTO pending_profiles (token_hash, app_id, provider, subject, email, name, image_url, return_to, expires_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + interval '30 minutes')",
            )
            .bind(crypto::sha256(token.as_bytes()))
            .bind(&app.id)
            .bind(provider.id())
            .bind(&profile.subject)
            .bind(&profile.email)
            .bind(&profile.name)
            .bind(&profile.image_url)
            .bind(return_to)
            .execute(&state.db)
            .await;
            if let Err(error) = saved {
                return server_error(error.into());
            }
            let cookie = Cookie::build((PROFILE_COOKIE, token))
                .http_only(true)
                .secure(state.config.cookie_secure)
                .same_site(SameSite::Lax)
                .path("/sign-in/email")
                .max_age(time::Duration::minutes(30))
                .build();
            (jar.add(cookie), Redirect::to("/sign-in/email")).into_response()
        }
    }
}

/// From the account page: attach the provider to whoever is signed in.
async fn link(
    state: &State,
    app: &App,
    client: &Client,
    provider: &Provider,
    profile: &Profile,
    user_id: &str,
    return_to: &str,
) -> Response {
    let to = |kind: &str, message: &str| {
        // Begun inside the app, which was checked to be one of its sites.
        if let Some(mut url) = page_in_app(return_to) {
            url.query_pairs_mut()
                .append_pair(&format!("connect_{kind}"), message);
            return Redirect::to(url.as_str()).into_response();
        }
        Redirect::to(&format!("/account?{kind}={}", q(message))).into_response()
    };
    let label = provider.label();
    match users::by_provider(&state.db, &app.id, provider.id(), &profile.subject).await {
        Ok(Some(owner)) if owner.id == user_id => {}
        Ok(Some(_)) => {
            let message = format!("That {label} account is already linked to another user.");
            return to("error", &message);
        }
        Ok(None) => {
            let done = async {
                let mut tx = state.db.begin().await?;
                let email = profile.email.as_deref();
                users::link_provider(
                    &mut tx,
                    &app.id,
                    user_id,
                    provider.id(),
                    &profile.subject,
                    email,
                )
                .await?;
                tx.commit().await
            }
            .await;
            if let Err(error) = done {
                return server_error(error.into());
            }
        }
        Err(error) => return server_error(error.into()),
    }
    let data = json!({ "provider": provider.id() });
    let who = Some(user_id);
    audit::log(&state.db, &app.id, who, "identity.linked", client, data).await;
    to("notice", &format!("{label} is linked."))
}

// ------------------------------------------------- proving an email address

#[derive(sqlx::FromRow)]
struct Pending {
    provider: String,
    subject: String,
    email: Option<String>,
    name: Option<String>,
    image_url: Option<String>,
    return_to: String,
}

/// Who is waiting to prove an address in this browser, and with what.
async fn pending(
    state: &State,
    app: &App,
    jar: &CookieJar,
) -> Result<(Pending, Provider), Response> {
    let expired = || failed("", "Sign-in took too long. Start again.");
    let token = jar.get(PROFILE_COOKIE).ok_or_else(expired)?;
    let found: Option<Pending> = sqlx::query_as(
        "SELECT provider, subject, email, name, image_url, return_to FROM pending_profiles \
         WHERE token_hash = $1 AND app_id = $2 AND expires_at > now()",
    )
    .bind(crypto::sha256(token.value().as_bytes()))
    .bind(&app.id)
    .fetch_optional(&state.db)
    .await
    .map_err(|error| server_error(error.into()))?;
    let found = found.ok_or_else(expired)?;
    let provider = Provider::usable(app, &found.provider).ok_or_else(expired)?;
    Ok((found, provider))
}

#[derive(Deserialize)]
struct EmailParams {
    email: Option<String>,
    error: Option<String>,
}

async fn email_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<EmailParams>,
) -> Response {
    let (found, provider) = match pending(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let (jar, csrf) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &csrf,
        return_to: &found.return_to,
    };
    let typed = params.email.or(found.email).unwrap_or_default();
    let page = views::provider_email(&ctx, provider.label(), &typed, params.error.as_deref());
    with_jar(jar, page)
}

#[derive(Deserialize)]
struct EmailForm {
    csrf: String,
    email: String,
}

async fn email(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<EmailForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (found, _) = match pending(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: "",
        return_to: &found.return_to,
    };
    match steps::send_provider_code(context, &form.email).await {
        Ok(Ok(email)) => {
            Redirect::to(&format!("/sign-in/email/code?email={}", q(&email))).into_response()
        }
        Ok(Err(message)) => Redirect::to(&format!(
            "/sign-in/email?email={}&error={}",
            q(&form.email),
            q(&message)
        ))
        .into_response(),
        Err(error) => server_error(error),
    }
}

async fn code_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<EmailParams>,
) -> Response {
    let (found, _) = match pending(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let Some(email) = params.email.as_deref().and_then(normalize_email) else {
        return Redirect::to("/sign-in/email").into_response();
    };
    let (jar, csrf) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &csrf,
        return_to: &found.return_to,
    };
    let error = params.error.as_deref();
    with_jar(
        jar,
        views::code(&ctx, CodeFor::Provider, &email, error, None),
    )
}

#[derive(Deserialize)]
struct CodeForm {
    csrf: String,
    email: String,
    code: String,
}

async fn code(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<CodeForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (found, provider) = match pending(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let Some(email) = normalize_email(&form.email) else {
        return Redirect::to("/sign-in/email").into_response();
    };
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: "",
        return_to: &found.return_to,
    };
    match steps::check_provider_code(context, &email, &form.code).await {
        Ok(None) => {}
        Ok(Some(message)) => {
            return Redirect::to(&format!(
                "/sign-in/email/code?email={}&error={}",
                q(&email),
                q(message)
            ))
            .into_response();
        }
        Err(error) => return server_error(error),
    }
    let token = jar
        .get(PROFILE_COOKIE)
        .map(|cookie| cookie.value().to_string());
    let spent = sqlx::query("DELETE FROM pending_profiles WHERE token_hash = $1")
        .bind(crypto::sha256(token.unwrap_or_default().as_bytes()))
        .execute(&state.db)
        .await;
    match spent {
        Ok(done) if done.rows_affected() == 1 => {}
        Ok(_) => return failed("", "Sign-in took too long. Start again."),
        Err(error) => return server_error(error.into()),
    }
    let profile = Profile {
        subject: found.subject,
        email: Some(email.clone()),
        email_verified: true,
        name: found.name,
        image_url: found.image_url,
    };
    match steps::enter(&state, &app, &client, &provider, &profile, Some(email)).await {
        Ok(entered) => {
            let return_to = &found.return_to;
            arrive(&state, &app, jar, &client, &provider, entered, return_to).await
        }
        Err(error) => server_error(error),
    }
}
