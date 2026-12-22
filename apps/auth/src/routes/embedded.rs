//! The API behind `<SignIn />` and `<SignUp />`: the same steps as the hosted
//! pages, for a form that lives in the app itself, on the app's own domain.
//!
//! An app with a server calls it with its secret key, from its own
//! `/api/auth` routes, and keeps the tokens in its own cookies. A
//! browser-only app calls it from an origin its settings allow.

use axum::extract::{FromRequestParts, State as AxState};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{hosted, oidc, waitlist};
use crate::apps::{self, App, SignUpMode, TwoFactor};
use crate::error::{ApiError, ApiResult};
use crate::providers::Provider;
use crate::steps::{self, Context, SecondStep, SignUp, SignedIn, Step};
use crate::users::{User, normalize_email};
use crate::{Client, HostApp, State, audit, second_factor, sessions};

pub const BASE: &str = "/v1/flow/";

pub fn router() -> Router<State> {
    Router::new()
        .route("/v1/flow/options", get(options))
        .route("/v1/flow/password", post(password))
        .route("/v1/flow/code", post(send_code))
        .route("/v1/flow/code/verify", post(check_code))
        .route("/v1/flow/second-factor", post(second))
        .route("/v1/flow/sign-up", post(sign_up))
        .route("/v1/flow/email/verify", post(verify_email))
        .route("/v1/flow/email/resend", post(resend))
        .route("/v1/flow/forgot", post(forgot))
        .route("/v1/flow/reset", post(reset))
        .route("/v1/flow/waitlist", post(join_waitlist))
}

/// Who is calling, checked: this app's server, or a page of this app.
struct Caller {
    app: App,
    client: Client,
    /// The app's server, which can keep a secret.
    server: bool,
}

impl FromRequestParts<State> for Caller {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Self::Rejection> {
        let HostApp(app) = HostApp::from_request_parts(parts, state)
            .await
            .map_err(|_| ApiError::NotFound)?;
        let Ok(mut client) = Client::from_request_parts(parts, state).await;
        let text = |headers: &HeaderMap, name: header::HeaderName| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string)
        };
        if let Some(auth) = text(&parts.headers, header::AUTHORIZATION) {
            let key = auth
                .strip_prefix("Bearer ")
                .filter(|key| key.starts_with("sk_"))
                .ok_or(ApiError::Unauthorized)?;
            let owner = apps::by_key(&state.db, "secret", key.trim()).await?;
            if owner.is_none_or(|owner| owner.id != app.id) {
                return Err(ApiError::Unauthorized);
            }
            // The visitor, as their server saw them, not the server itself.
            let name = |name: &'static str| header::HeaderName::from_static(name);
            if let Some(ip) = text(&parts.headers, name("x-multivrs-client-ip"))
                .and_then(|ip| ip.trim().parse::<std::net::IpAddr>().ok())
            {
                client.ip = Some(ip.to_string());
            }
            client.user_agent = text(&parts.headers, name("x-multivrs-client-agent"));
            return Ok(Self {
                app,
                client,
                server: true,
            });
        }
        match text(&parts.headers, header::ORIGIN) {
            Some(origin) if apps::browser_origin_allowed(&app, &origin) => Ok(Self {
                app,
                client,
                server: false,
            }),
            _ => Err(ApiError::Unauthorized),
        }
    }
}

impl Caller {
    fn context<'a>(&'a self, state: &'a State) -> Context<'a> {
        Context {
            state,
            app: &self.app,
            client: &self.client,
            // Codes alone: an emailed link would open a page of ours.
            browser: "",
            return_to: "/account",
        }
    }

    async fn answer(&self, state: &State, step: Step) -> ApiResult<Json<Value>> {
        match step {
            Step::Refused(message) => Err(refused(message)),
            Step::CheckEmail(email) => Ok(check_email(&email)),
            Step::Passed { user, method } => self.finish(state, &user, method).await,
        }
    }

    /// The first factor is done: ask for the second, or sign them in.
    async fn finish(&self, state: &State, user: &User, method: &str) -> ApiResult<Json<Value>> {
        let app = &self.app;
        if second_factor::status(&state.db, &app.id, &user.id)
            .await?
            .is_some()
        {
            let step = steps::hold(state, app, user, method, "/account").await?;
            return Ok(Json(json!({ "status": "second_factor", "step": step })));
        }
        if app.settings.two_factor == TwoFactor::Required {
            // Turning it on happens on the hosted page, so no tokens yet.
            return Ok(Json(json!({ "status": "set_up_second_factor" })));
        }
        let signed_in = SignedIn {
            user,
            method,
            second: None,
            two_factor: false,
        };
        self.sign_in(state, signed_in).await
    }

    async fn sign_in(&self, state: &State, signed_in: SignedIn<'_>) -> ApiResult<Json<Value>> {
        let app = &self.app;
        let user_id = signed_in.user.id.clone();
        let (session, _) = steps::start_session(state, app, &self.client, signed_in).await?;
        // A browser can't keep a refresh token as safely as a server, so the
        // one it gets changes on every use.
        let refresh =
            sessions::create_refresh_token(&state.db, &app.id, &session.id, !self.server).await?;
        let access = oidc::access_token(state, app, &session).await?;
        let data = json!({ "session_id": session.id });
        let user = Some(user_id.as_str());
        audit::log(&state.db, &app.id, user, "token.issued", &self.client, data).await;
        Ok(Json(json!({
            "status": "signed_in",
            "access_token": access,
            "refresh_token": refresh,
            "expires_in": oidc::ACCESS_TOKEN_SECONDS,
        })))
    }
}

fn refused(message: impl Into<String>) -> ApiError {
    ApiError::BadRequest("refused", message.into())
}

fn check_email(email: &str) -> Json<Value> {
    Json(json!({ "status": "check_email", "email": email }))
}

fn address(typed: &str) -> ApiResult<String> {
    normalize_email(typed).ok_or_else(|| refused("Enter a valid email address."))
}

/// What the form should show. Nothing here is secret: the hosted page shows
/// the same to anyone.
async fn options(caller: Caller) -> Json<Value> {
    let app = &caller.app;
    let settings = &app.settings;
    let methods = &settings.methods;
    let providers: Vec<&str> = Provider::ALL
        .into_iter()
        .filter(|provider| provider.enabled(app))
        .map(Provider::as_str)
        .collect();
    Json(json!({
        "name": app.display_name(),
        "logo_url": settings.branding.logo_url,
        "color": app.brand_color(),
        "ink": app.brand_ink(),
        "password": methods.password,
        // A link would open a page of ours, so those apps send a code here too.
        "email_code": methods.emails(),
        "username": methods.username,
        "providers": providers,
        "min_password_length": settings.password.min_length.max(8),
        "waitlist": settings.restrictions.mode == SignUpMode::Waitlist,
        "badge": !settings.branding.hide_badge,
        "development": app.is_development(),
    }))
}

#[derive(Deserialize)]
struct PasswordBody {
    identifier: String,
    password: String,
}

async fn password(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<PasswordBody>,
) -> ApiResult<Json<Value>> {
    let step = steps::password(caller.context(&state), &body.identifier, body.password).await?;
    caller.answer(&state, step).await
}

#[derive(Deserialize)]
struct EmailBody {
    email: String,
}

async fn send_code(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<EmailBody>,
) -> ApiResult<Json<Value>> {
    let email = steps::send_sign_in_code(caller.context(&state), &body.email)
        .await?
        .map_err(refused)?;
    Ok(check_email(&email))
}

#[derive(Deserialize)]
struct CodeBody {
    email: String,
    code: String,
}

async fn check_code(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<CodeBody>,
) -> ApiResult<Json<Value>> {
    if !caller.app.settings.methods.emails() {
        return Err(refused("Signing in by email is turned off for this app."));
    }
    let email = address(&body.email)?;
    let step = steps::check_sign_in_code(caller.context(&state), &email, &body.code).await?;
    caller.answer(&state, step).await
}

#[derive(Deserialize)]
struct SecondBody {
    step: String,
    code: String,
    #[serde(default)]
    backup: bool,
}

async fn second(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<SecondBody>,
) -> ApiResult<Json<Value>> {
    let Caller { app, client, .. } = &caller;
    let SecondBody { step, code, backup } = body;
    match steps::second_step(&state, app, client, &step, &code, backup).await? {
        SecondStep::Refused(message) => Err(refused(message)),
        SecondStep::Expired => Err(ApiError::BadRequest(
            "expired",
            "Sign-in took too long. Start again.".into(),
        )),
        SecondStep::Passed { user, held, second } => {
            let signed_in = SignedIn {
                user: &user,
                method: &held.method,
                second: Some(second),
                two_factor: true,
            };
            let answer = caller.sign_in(&state, signed_in).await?;
            if backup {
                hosted::tell_backup_used(&state, app, &user).await;
            }
            Ok(answer)
        }
    }
}

#[derive(Deserialize)]
struct SignUpBody {
    email: String,
    password: String,
    name: Option<String>,
    username: Option<String>,
}

async fn sign_up(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<SignUpBody>,
) -> ApiResult<Json<Value>> {
    let name = hosted::tidy_name(body.name.as_deref());
    let new = SignUp {
        email: &body.email,
        password: &body.password,
        name: name.as_deref(),
        username: body.username.as_deref(),
    };
    let step = steps::sign_up(caller.context(&state), new).await?;
    caller.answer(&state, step).await
}

async fn verify_email(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<CodeBody>,
) -> ApiResult<Json<Value>> {
    let email = address(&body.email)?;
    let step = steps::verify_email(caller.context(&state), &email, &body.code).await?;
    caller.answer(&state, step).await
}

async fn resend(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<EmailBody>,
) -> ApiResult<Json<Value>> {
    let email = address(&body.email)?;
    steps::resend_verification(caller.context(&state), &email).await?;
    Ok(check_email(&email))
}

async fn forgot(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<EmailBody>,
) -> ApiResult<Json<Value>> {
    let email = address(&body.email)?;
    steps::forgot_password(caller.context(&state), &email).await?;
    Ok(check_email(&email))
}

#[derive(Deserialize)]
struct ResetBody {
    email: String,
    code: String,
    password: String,
}

async fn reset(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<ResetBody>,
) -> ApiResult<Json<Value>> {
    let email = address(&body.email)?;
    let context = caller.context(&state);
    let step = steps::reset_password(context, &email, &body.code, &body.password).await?;
    caller.answer(&state, step).await
}

async fn join_waitlist(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<EmailBody>,
) -> ApiResult<Json<Value>> {
    if caller.app.settings.restrictions.mode != SignUpMode::Waitlist {
        return Err(refused("This app has no waitlist. Sign up instead."));
    }
    waitlist::ask(&state, &caller.app, &caller.client, &body.email)
        .await?
        .map_err(refused)?;
    Ok(Json(json!({ "status": "waiting" })))
}
