//! The API behind `<SignIn />` and `<SignUp />`: the same steps as the hosted
//! pages, for a form that lives in the app itself, on the app's own domain.
//!
//! An app with a server calls it with its secret key, from its own
//! `/api/auth` routes, and keeps the tokens in its own cookies. A
//! browser-only app calls it from an origin its settings allow.

use axum::extract::{FromRequestParts, Query, State as AxState};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{email_links, hosted, oidc, social, waitlist};
use crate::account::tell_backup_used;
use crate::apps::{self, App, SignUpMode, TwoFactor};
use crate::error::{ApiError, ApiResult};
use crate::passkeys::{self, Answer, Site};
use crate::providers::{self, Provider};
use crate::ratelimit::MINUTE;
use crate::steps::{
    self, Context, Entered, Held, SecondStep, SetUp, SignUp, SignedIn, Stage, Step,
};
use crate::users::{self, User, normalize_email};
use crate::{
    Client, HostApp, State, audit, challenge, crypto, google, guests, hooks, invitations,
    organizations, second_factor, sessions, verify, views, words,
};

pub const BASE: &str = "/v1/flow/";

pub fn router() -> Router<State> {
    Router::new()
        .route("/v1/flow/options", get(options))
        .route("/v1/flow/password", post(password))
        .route("/v1/flow/code", post(send_code))
        .route("/v1/flow/code/verify", post(check_code))
        .route("/v1/flow/second-factor", post(second))
        .route("/v1/flow/second-factor/start", post(start_second))
        .route("/v1/flow/second-factor/confirm", post(confirm_second))
        .route("/v1/flow/arrive", post(arrive))
        .route("/v1/flow/provider/email", post(provider_email))
        .route("/v1/flow/provider/verify", post(provider_verify))
        .route("/v1/flow/link", post(link))
        .route("/v1/flow/link/open", post(open_link))
        .route("/v1/flow/passkey/start", post(start_passkey))
        .route("/v1/flow/passkey/finish", post(finish_passkey))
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
    /// This browser's mark, for links in emails it asks for.
    browser: Option<String>,
    /// Where on their site they were going.
    return_to: Option<String>,
    /// The address of the page they're on.
    origin: Option<String>,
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
        let (browser, return_to) = (own("x-multivrs-browser"), own("x-multivrs-return-to"));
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
                browser,
                return_to,
                origin: own("x-multivrs-origin"),
            });
        }
        match text(&parts.headers, header::ORIGIN) {
            Some(origin) if apps::browser_origin_allowed(&app, &origin) => Ok(Self {
                app,
                client,
                server: false,
                session,
                proof,
                browser,
                return_to,
                origin: Some(origin),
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

    /// Where a passkey would be used.
    fn site(&self) -> ApiResult<Site> {
        self.origin
            .as_deref()
            .and_then(|origin| Site::of(&self.app, origin))
            .ok_or_else(|| ApiError::BadRequest("wrong_address", passkeys::NOT_HERE.into()))
    }

    fn context<'a>(&'a self, state: &'a State) -> Context<'a> {
        Context {
            state,
            app: &self.app,
            client: &self.client,
            // Codes alone until we know which page of theirs a link can open.
            browser: match &self.app.settings.pages.sign_in_url {
                Some(_) => self.browser.as_deref().unwrap_or_default(),
                None => "",
            },
            return_to: self
                .return_to
                .as_deref()
                .filter(|path| path.len() <= 2000 && hosted::safe_return(Some(path)) == **path)
                .unwrap_or("/"),
            in_app: true,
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
            let held = Held {
                user_id: user.id.clone(),
                method: method.into(),
                ..Default::default()
            };
            let step = steps::hold(state, app, Stage::SetUp, &held, 30).await?;
            return Ok(Json(
                json!({ "status": "set_up_second_factor", "step": step }),
            ));
        }
        let signed_in = SignedIn {
            user,
            method,
            second: None,
            two_factor: false,
            acting: None,
        };
        self.sign_in(state, signed_in).await
    }

    async fn sign_in(&self, state: &State, signed_in: SignedIn<'_>) -> ApiResult<Json<Value>> {
        let app = &self.app;
        // Whatever was here before has nothing to do with the user.
        let guest = match signed_in.acting {
            Some(_) => None,
            None => self.guest(state).await?,
        };
        let mut user = signed_in.user.clone();
        if let Some(guest) = &guest {
            guests::carry_terms(state, guest, &mut user).await?;
        }
        if signed_in.acting.is_none() && app.needs_terms(&user) {
            let held = Held {
                user_id: user.id.clone(),
                method: signed_in.method.into(),
                second: signed_in.second.map(str::to_string),
                ..Default::default()
            };
            let step = steps::hold(state, app, Stage::Terms, &held, 30).await?;
            return Ok(Json(json!({ "status": "accept_terms", "step": step })));
        }
        if signed_in.acting.is_none() {
            hooks::before_sign_in(state, app, &self.client, signed_in.method, &user).await?;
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

#[derive(Deserialize)]
struct OptionParams {
    /// The token in an invitation link, to fill in the address it went to.
    invite: Option<String>,
}

/// What the form should show. Nothing here is secret: the hosted page shows
/// the same to anyone.
async fn options(
    AxState(state): AxState<State>,
    caller: Caller,
    Query(params): Query<OptionParams>,
) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    let invited = match params.invite.as_deref() {
        Some(token) => invitations::email_for(&state.db, &app.id, token).await?,
        None => None,
    };
    let settings = &app.settings;
    let to_join = match params.invite.as_deref() {
        Some(token) if invited.is_none() && settings.organizations.enabled => {
            organizations::invited(&state.db, &app.id, token).await?
        }
        _ => None,
    };
    let (invited, organization) = match to_join {
        Some((email, name)) => (Some(email), Some(name)),
        None => (invited, None),
    };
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
        // The form always takes a code, which comes with any link.
        "email_code": methods.emails(),
        "username": methods.username,
        // Only where the page asking could use one.
        "passkey": methods.passkey && caller.site().is_ok(),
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
        "invited_email": invited,
        // Set when it's to an organization, not only the app.
        "invited_to": organization,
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
                acting: None,
            };
            let answer = caller.sign_in(&state, signed_in).await?;
            if backup {
                tell_backup_used(&state, app, &user).await;
            }
            Ok(answer)
        }
    }
}

/// What their browser needs to ask for a passkey.
async fn start_passkey(AxState(state): AxState<State>, caller: Caller) -> ApiResult<Json<Value>> {
    let started = steps::ask_passkey(caller.context(&state), &caller.site()?)
        .await?
        .map_err(refused)?;
    Ok(Json(json!({
        "status": "use_passkey",
        "step": started.token,
        "passkey": started.options,
    })))
}

#[derive(Deserialize)]
struct PasskeyBody {
    step: String,
    credential: Answer,
}

async fn finish_passkey(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<PasskeyBody>,
) -> ApiResult<Json<Value>> {
    let site = caller.site()?;
    let cx = caller.context(&state);
    let user = steps::check_passkey(cx, &site, &body.step, &body.credential)
        .await?
        .map_err(refused)?;
    caller.sign_in(&state, SignedIn::by_passkey(&user)).await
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
        two_factor: held.second.is_some() || held.method == steps::PASSKEY,
        acting: None,
    };
    caller.sign_in(&state, signed_in).await
}

fn expired() -> ApiError {
    ApiError::BadRequest("expired", "Sign-in took too long. Start again.".into())
}

/// What their authenticator app needs, when the app wants everyone to have one.
async fn start_second(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<StepBody>,
) -> ApiResult<Json<Value>> {
    let found = steps::begin_set_up(&state, &caller.app, &body.step).await?;
    let (user, secret) = found.ok_or_else(expired)?;
    let account = user.email.as_deref().unwrap_or(&user.id);
    let url = second_factor::otpauth_url(caller.app.display_name(), account, &secret);
    Ok(Json(json!({
        "status": "set_up_second_factor",
        "step": body.step,
        "secret": second_factor::base32(&secret),
        "qr_svg": views::qr_svg(&url),
        "url": url,
    })))
}

/// Their first code. The answer has their backup codes, to show once,
/// whatever comes next.
async fn confirm_second(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<SecondBody>,
) -> ApiResult<Json<Value>> {
    let Caller { app, client, .. } = &caller;
    match steps::finish_set_up(&state, app, client, &body.step, &body.code).await? {
        SetUp::Refused(message) => Err(refused(message)),
        SetUp::Expired => Err(expired()),
        SetUp::Done {
            user,
            held,
            backup_codes,
        } => {
            let signed_in = SignedIn {
                user: &user,
                method: &held.method,
                second: Some("authenticator"),
                two_factor: true,
                acting: None,
            };
            let Json(mut answer) = caller.sign_in(&state, signed_in).await?;
            answer["backup_codes"] = json!(backup_codes);
            Ok(Json(answer))
        }
    }
}

#[derive(Deserialize)]
struct ArriveBody {
    step: String,
    /// Kept by whoever sent them to the provider.
    code_verifier: String,
}

/// Back in the app from a provider: what's left, or their tokens.
async fn arrive(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<ArriveBody>,
) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    let challenge = crypto::pkce_challenge(&body.code_verifier);
    let proved = |kept: &str| crypto::equal(kept.as_bytes(), challenge.as_bytes());
    if let Some(held) = steps::spend(&state, app, Stage::Arrived, &body.step).await? {
        if !proved(&held.return_to) {
            return Err(expired());
        }
        let user = users::by_id(&state.db, &app.id, &held.user_id)
            .await?
            .filter(|user| !user.banned)
            .ok_or_else(expired)?;
        return caller.finish(&state, &user, &held.method).await;
    }
    let found = take(&state, app, "arrived", &body.step).await?;
    let found = found
        .filter(|found| proved(&found.return_to))
        .ok_or_else(expired)?;
    let provider = Provider::usable(app, &found.provider).ok_or_else(expired)?;
    let email = found.email.clone();
    let profile = found.profile(None);
    let step = social::keep(&state, app, "email", &provider, &profile, "", None).await?;
    Ok(Json(json!({
        "status": "needs_email",
        "step": step,
        "email": email,
        "provider": provider.label(),
    })))
}

/// Pick up what a provider said, which nobody can then pick up again.
async fn take(
    state: &State,
    app: &App,
    stage: &str,
    token: &str,
) -> sqlx::Result<Option<social::Pending>> {
    sqlx::query_as(
        "DELETE FROM pending_profiles WHERE token_hash = $1 AND app_id = $2 AND stage = $3 \
         AND expires_at > now() RETURNING provider, subject, email, name, image_url, return_to",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .bind(stage)
    .fetch_optional(&state.db)
    .await
}

/// Still waiting for an address, so a code may go out for it.
async fn waits_for_email(state: &State, app: &App, token: &str) -> ApiResult<()> {
    let waiting: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM pending_profiles WHERE token_hash = $1 AND app_id = $2 \
         AND stage = 'email' AND expires_at > now())",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .fetch_one(&state.db)
    .await?;
    if waiting { Ok(()) } else { Err(expired()) }
}

#[derive(Deserialize)]
struct ProviderEmailBody {
    step: String,
    email: String,
    #[serde(default)]
    code: String,
}

/// Their provider vouched for no address, so they prove one here.
async fn provider_email(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<ProviderEmailBody>,
) -> ApiResult<Json<Value>> {
    waits_for_email(&state, &caller.app, &body.step).await?;
    let email = steps::send_provider_code(caller.context(&state), &body.email)
        .await?
        .map_err(refused)?;
    Ok(check_email(&email))
}

async fn provider_verify(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<ProviderEmailBody>,
) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    waits_for_email(&state, app, &body.step).await?;
    let email = address(&body.email)?;
    let wrong = steps::check_provider_code(caller.context(&state), &email, &body.code).await?;
    if let Some(message) = wrong {
        return Err(refused(message));
    }
    let found = take(&state, app, "email", &body.step).await?;
    let found = found.ok_or_else(expired)?;
    let provider = Provider::usable(app, &found.provider).ok_or_else(expired)?;
    let profile = found.profile(Some(email.clone()));
    let entered = steps::enter(
        &state,
        app,
        &caller.client,
        &provider,
        &profile,
        Some(email),
    );
    match entered.await? {
        Entered::In(user) => caller.finish(&state, &user, provider.id()).await,
        Entered::Waiting => Ok(Json(json!({ "status": "waiting" }))),
        Entered::Refused(message) => Err(refused(message)),
        Entered::NeedsEmail(_) => Err(expired()),
    }
}

const LINK_GONE: &str = "That link has expired or was already used. Ask for a new one.";

/// Someone opened a link from an email on the app's page. This only says what
/// it would do: scanners open links too.
async fn link(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<TokenBody>,
) -> ApiResult<Json<Value>> {
    let app = &caller.app;
    if body.token.starts_with(steps::SIGN_IN_TOKEN) {
        let held = steps::held(&state, app, Stage::Token, &body.token).await?;
        let user = match held {
            Some(held) => users::by_id(&state.db, &app.id, &held.user_id).await?,
            None => None,
        };
        let user = user
            .filter(|user| !user.banned)
            .ok_or_else(|| refused(LINK_GONE))?;
        let who = user.email.or(user.username).unwrap_or(user.id);
        return Ok(Json(
            json!({ "status": "open_link", "email": who, "at_once": false }),
        ));
    }
    let browser = caller.browser.as_deref();
    let link = email_links::find(&state, app, browser, &body.token)
        .await?
        .ok_or_else(|| refused(LINK_GONE))?;
    if !email_links::usable(app, &link) {
        return Err(refused(
            "This link only works in the browser that asked for it. Open the email there instead.",
        ));
    }
    Ok(Json(json!({
        "status": "open_link",
        "email": link.email,
        "at_once": link.same_browser,
    })))
}

async fn open_link(
    AxState(state): AxState<State>,
    caller: Caller,
    Json(body): Json<TokenBody>,
) -> ApiResult<Json<Value>> {
    if body.token.starts_with(steps::SIGN_IN_TOKEN) {
        return token(AxState(state), caller, Json(body)).await;
    }
    let Caller { app, client, .. } = &caller;
    let key = format!("verify:ip:{}", client.key());
    if !state.limiter.allow(&key, 30, MINUTE) {
        return Err(refused("Too many attempts. Wait a minute and try again."));
    }
    let browser = caller.browser.as_deref();
    let link = email_links::find(&state, app, browser, &body.token)
        .await?
        .filter(|link| email_links::usable(app, link))
        .ok_or_else(|| refused(LINK_GONE))?;
    if !verify::use_link(&state.db, &app.id, &body.token).await? {
        return Err(refused(LINK_GONE));
    }
    let (found, method) = email_links::whose(&state, app, client, &link).await;
    let user = found?.map_err(refused)?;
    caller.finish(&state, &user, method).await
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
        method: &held.method,
        second: None,
        two_factor: true,
        acting: held.acting(),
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
