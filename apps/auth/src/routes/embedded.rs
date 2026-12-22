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
use crate::account::tell_backup_used;
use crate::apps::{self, App, SignUpMode, TwoFactor};
use crate::error::{ApiError, ApiResult};
use crate::providers::{self, Provider};
use crate::steps::{self, Context, Entered, Held, SecondStep, SignUp, SignedIn, Stage, Step};
use crate::users::{self, User, normalize_email};
use crate::{
    Client, HostApp, State, audit, challenge, google, guests, second_factor, sessions, words,
};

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
        .route("/v1/flow/challenge", get(puzzle))
        .route("/v1/flow/terms", post(terms))
        .route("/v1/flow/guest", post(guest))
        .route("/v1/flow/guest/hold", post(hold_guest))
        .route("/v1/flow/token", post(token))
        .route("/v1/flow/google", post(google_prompt))
}

/// Who is calling, checked: this app's server, or a page of this app.
struct Caller {
    app: App,
    client: Client,
    /// The app's server, which can keep a secret.
    server: bool,
    /// The refresh token of whoever is using the app now: maybe a guest.
    session: Option<String>,
    /// The puzzle this browser solved, for apps that ask for one.
    proof: Option<String>,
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
        let own = |name: &'static str| {
            text(&parts.headers, header::HeaderName::from_static(name))
                .filter(|value| !value.is_empty())
        };
        let (session, proof) = (own("x-multivrs-session"), own("x-multivrs-proof"));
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
                session,
                proof,
            });
        }
        match text(&parts.headers, header::ORIGIN) {
            Some(origin) if apps::browser_origin_allowed(&app, &origin) => Ok(Self {
                app,
                client,
                server: false,
                session,
                proof,
            }),
            _ => Err(ApiError::Unauthorized),
        }
    }
}

impl Caller {
    /// Stop a bot before the step that would send an email or make an account.
    async fn human(&self, state: &State) -> ApiResult<()> {
        match challenge::refusal(state, &self.app, self.proof.as_deref()).await? {
            Some(message) => Err(refused(message)),
            None => Ok(()),
        }
    }

    /// The guest who is signing in or up, if they were using the app as one.
    async fn guest(&self, state: &State) -> sqlx::Result<Option<User>> {
        let Some(token) = self.session.as_deref() else {
            return Ok(None);
        };
        let app_id = &self.app.id;
        let Some(session) = sessions::by_refresh_token(&state.db, app_id, token).await? else {
            return Ok(None);
        };
        let user = users::by_id(&state.db, app_id, &session.user_id).await?;
        Ok(user.filter(|user| user.guest && !user.banned))
    }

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
            let held = Held {
                user_id: user.id.clone(),
                method: method.into(),
                ..Default::default()
            };
            let step = steps::hold(state, app, Stage::Second, &held, 10).await?;
            return Ok(Json(json!({ "status": "second_factor", "step": step })));
        }
        if app.settings.two_factor == TwoFactor::Required && !user.guest {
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
        let guest = self.guest(state).await?;
        let mut user = signed_in.user.clone();
        if let Some(guest) = &guest {
            guests::carry_terms(state, guest, &mut user).await?;
        }
        if app.needs_terms(&user) {
            let held = Held {
                user_id: user.id.clone(),
                method: signed_in.method.into(),
                second: signed_in.second.map(str::to_string),
                ..Default::default()
            };
            let step = steps::hold(state, app, Stage::Terms, &held, 30).await?;
            return Ok(Json(json!({ "status": "accept_terms", "step": step })));
        }
        if let Some(guest) = guest {
            user = guests::join(state, app, &self.client, &guest.id, user).await?;
        }
        let signed_in = SignedIn {
            user: &user,
            ..signed_in
        };
        let (session, _) = steps::start_session(state, app, &self.client, signed_in).await?;
        // A browser can't keep a refresh token as safely as a server, so the
        // one it gets changes on every use.
        let refresh =
            sessions::create_refresh_token(&state.db, &app.id, &session.id, !self.server).await?;
        let access = oidc::access_token(state, app, &session, &user).await?;
        let data = json!({ "session_id": session.id });
        let who = Some(user.id.as_str());
        audit::log(&state.db, &app.id, who, "token.issued", &self.client, data).await;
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
async fn options(AxState(state): AxState<State>, caller: Caller) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    let settings = &app.settings;
    let methods = &settings.methods;
    let providers = Provider::on(settings);
    let ids: Vec<&str> = providers.iter().map(Provider::id).collect();
    let buttons: Vec<Value> = providers.iter().map(Provider::describe).collect();
    let one_tap = one_tap_client(&state, app).await?;
    Ok(Json(json!({
        "name": app.display_name(),
        "logo_url": settings.branding.logo_url,
        "color": app.brand_color(),
        "ink": app.brand_ink(),
        "password": methods.password,
        // A link would open a page of ours, so those apps send a code here too.
        "email_code": methods.emails(),
        "username": methods.username,
        "providers": ids,
        "provider_buttons": buttons,
        "min_password_length": settings.password.min_length.max(8),
        "waitlist": settings.restrictions.mode == SignUpMode::Waitlist,
        "badge": !settings.branding.hide_badge,
        "guest": methods.guest,
        "terms_url": settings.legal.terms_url,
        "privacy_url": settings.legal.privacy_url,
        "terms_required": settings.legal.required,
        "bot_protection": settings.bot_protection,
        "one_tap_client_id": one_tap,
        "development": app.is_development(),
        "phrases": words::current().all(),
    })))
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
    caller.human(&state).await?;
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
    caller.human(&state).await?;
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
                tell_backup_used(&state, app, &user).await;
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
    #[serde(default)]
    accepts_terms: bool,
}

async fn sign_up(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<SignUpBody>,
) -> ApiResult<Json<Value>> {
    caller.human(&state).await?;
    let name = hosted::tidy_name(body.name.as_deref());
    let new = SignUp {
        email: &body.email,
        password: &body.password,
        name: name.as_deref(),
        username: body.username.as_deref(),
        accepts_terms: body.accepts_terms,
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
    caller.human(&state).await?;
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
    caller.human(&state).await?;
    waitlist::ask(&state, &caller.app, &caller.client, &body.email)
        .await?
        .map_err(refused)?;
    Ok(Json(json!({ "status": "waiting" })))
}

async fn puzzle(AxState(state): AxState<State>, caller: Caller) -> Json<Value> {
    Json(challenge::issue(&state, &caller.app))
}

#[derive(Deserialize)]
struct StepBody {
    step: String,
}

/// They agreed, so finish what was waiting for it.
async fn terms(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<StepBody>,
) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    let expired = || ApiError::BadRequest("expired", "Sign-in took too long. Start again.".into());
    let held = steps::spend(&state, app, Stage::Terms, &body.step)
        .await?
        .ok_or_else(expired)?;
    users::accept_terms(&state.db, &held.user_id).await?;
    let user = users::by_id(&state.db, &app.id, &held.user_id)
        .await?
        .filter(|user| !user.banned)
        .ok_or_else(expired)?;
    let signed_in = SignedIn {
        user: &user,
        method: &held.method,
        second: held.second.as_deref(),
        two_factor: held.second.is_some(),
    };
    caller.sign_in(&state, signed_in).await
}

async fn guest(AxState(state): AxState<State>, caller: Caller) -> ApiResult<Json<Value>> {
    let user = match caller.guest(&state).await? {
        Some(user) => user,
        None => {
            caller.human(&state).await?;
            guests::create(&state, &caller.app, &caller.client)
                .await?
                .map_err(refused)?
        }
    };
    caller.finish(&state, &user, "guest").await
}

/// A guest is leaving for a provider's page. This goes along in the address,
/// good once, so they come back as themselves.
async fn hold_guest(AxState(state): AxState<State>, caller: Caller) -> ApiResult<Json<Value>> {
    let Some(guest) = caller.guest(&state).await? else {
        return Ok(Json(json!({ "guest_token": null })));
    };
    let held = Held {
        user_id: guest.id,
        method: "guest".into(),
        ..Default::default()
    };
    let token = steps::hold(&state, &caller.app, Stage::Guest, &held, 30).await?;
    Ok(Json(json!({ "guest_token": token })))
}

#[derive(Deserialize)]
struct TokenBody {
    token: String,
}

/// Sign in with a token the app's own server made for this person.
async fn token(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<TokenBody>,
) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    let gone = || refused("That sign-in link has expired or was already used.");
    let held = steps::spend(&state, app, Stage::Token, &body.token)
        .await?
        .ok_or_else(gone)?;
    let user = users::by_id(&state.db, &app.id, &held.user_id)
        .await?
        .filter(|user| !user.banned)
        .ok_or_else(gone)?;
    let signed_in = SignedIn {
        user: &user,
        method: "sign_in_token",
        second: None,
        two_factor: true,
    };
    caller.sign_in(&state, signed_in).await
}

/// The Google client to show Google's own prompt for. It needs the app's own:
/// Google only shows it on sites listed with the client.
async fn one_tap_client(state: &State, app: &App) -> anyhow::Result<Option<String>> {
    let methods = &app.settings.methods;
    if !(methods.google && methods.google_one_tap) {
        return Ok(None);
    }
    let saved = providers::saved(state, &app.id).await?;
    Ok(saved.get("google").map(|(client_id, _)| client_id.clone()))
}

#[derive(Deserialize)]
struct GoogleBody {
    credential: String,
}

async fn google_prompt(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<GoogleBody>,
) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    let turned_off = || refused("Google's prompt is turned off for this app.");
    let client_id = one_tap_client(&state, app).await?.ok_or_else(turned_off)?;
    let provider = Provider::usable(app, "google").ok_or_else(turned_off)?;
    let profile = google::check(&state, &client_id, &body.credential)
        .await
        .map_err(|error| {
            tracing::info!(?error, "google prompt");
            refused("Google didn't confirm the sign-in. Try again.")
        })?;
    let email = profile
        .email
        .as_deref()
        .filter(|_| profile.email_verified)
        .and_then(normalize_email);
    match steps::enter(&state, app, &caller.client, &provider, &profile, email).await? {
        Entered::In(user) => caller.finish(&state, &user, "google").await,
        Entered::Waiting => Ok(Json(json!({ "status": "waiting" }))),
        Entered::Refused(message) => Err(refused(message)),
        Entered::NeedsEmail(_) => Err(refused(
            "Your Google account has no verified email address. Sign in another way.",
        )),
    }
}
