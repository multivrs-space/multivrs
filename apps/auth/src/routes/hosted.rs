//! Hosted pages at `<slug>.<base domain>`: sign in, sign up, email codes,
//! email verification, password reset, Google and GitHub, the account page
//! and sign-out. Plain HTML forms, so they work without JavaScript.

use axum::extract::{Path, Query, RawQuery, State as AxState};
use axum::http::StatusCode;
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Router};
use axum_extra::extract::CookieJar;
use axum_extra::extract::cookie::{Cookie, SameSite};
use serde::Deserialize;
use serde_json::json;

use crate::apps::{App, SignUpMode};
use crate::html::{self, q};
use crate::providers::{self, Provider};
use crate::ratelimit::{MINUTE, TEN_MINUTES};
use crate::restrictions;
use crate::sessions::{self, Session};
use crate::steps::{self, Context, SignUp, SignedIn, Step, claim_unverified, code_message};
use crate::users::{self, User, WayIn, normalize_email};
use crate::verify::{self, Ask, Checked, Purpose, Started};
use crate::views::{self, CodeFor, Ctx};
use crate::{Client, HostApp, State, audit, crypto, email, invitations, passkeys, second_factor};

pub const SESSION_COOKIE: &str = "__mv_session";
/// Which method this browser last signed in with, to mark it next time.
const LAST_USED_COOKIE: &str = "__mv_last";
const CSRF_COOKIE: &str = "__mv_csrf";
/// Marks the browser that asked for an emailed link.
pub(super) const ASK_COOKIE: &str = "__mv_ask";
/// Ties a Google or GitHub sign-in to the browser that started it.
const OAUTH_COOKIE: &str = "__mv_oauth";

pub fn router() -> Router<State> {
    Router::new()
        .route("/", get(|| async { Redirect::to("/account") }))
        .route("/sign-in", get(sign_in_page).post(sign_in_password))
        .route(
            "/sign-in/code",
            get(sign_in_code_page).post(sign_in_code_start),
        )
        .route("/sign-in/code/verify", post(sign_in_code_verify))
        .route("/sign-up", get(sign_up_page).post(sign_up))
        .route("/verify-email", get(verify_email_page).post(verify_email))
        .route("/verify-email/resend", post(verify_email_resend))
        .route("/forgot-password", get(forgot_page).post(forgot))
        .route("/reset-password", get(reset_page).post(reset))
        .route("/oauth/{provider}/start", get(provider_start))
        .route("/oauth/{provider}/callback", get(provider_callback))
        .route("/shared/{provider}/callback", get(shared_callback))
        .route("/account", get(account_page))
        .route("/account/profile", post(account_profile))
        .route("/account/username", post(account_username))
        .route("/account/password", post(account_password))
        .route("/account/email", get(change_email_page).post(change_email))
        .route("/account/email/verify", post(change_email_verify))
        .route("/account/email/resend", post(change_email_resend))
        .route("/account/identities/{id}/unlink", post(account_unlink))
        .route(
            "/account/sessions/{id}/revoke",
            post(account_revoke_session),
        )
        .route(
            "/account/sessions/revoke-others",
            post(account_revoke_others),
        )
        .route("/account/delete", post(account_delete))
        .route("/sign-out", post(sign_out))
}

// ---------------------------------------------------------------- helpers

/// The signed-in session on this app's domain, if any.
pub async fn current_session(
    state: &State,
    app: &App,
    jar: &CookieJar,
) -> anyhow::Result<Option<(Session, User)>> {
    let Some(cookie) = jar.get(SESSION_COOKIE) else {
        return Ok(None);
    };
    let Some(session) = sessions::by_token(&state.db, &app.id, cookie.value()).await? else {
        return Ok(None);
    };
    let Some(user) = users::by_id(&state.db, &app.id, &session.user_id).await? else {
        return Ok(None);
    };
    if user.banned {
        return Ok(None);
    }
    Ok(Some((session, user)))
}

fn session_cookie(state: &State, app: &App, token: String) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE, token))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Lax)
        .path("/")
        .max_age(time::Duration::days(i64::from(
            app.settings.session.max_days.max(1),
        )))
        .build()
}

fn removal(name: &'static str) -> Cookie<'static> {
    Cookie::build((name, ""))
        .path("/")
        .max_age(time::Duration::ZERO)
        .build()
}

/// The CSRF token for this browser, set as a cookie the first time.
pub(super) fn csrf(state: &State, jar: CookieJar) -> (CookieJar, String) {
    if let Some(existing) = jar.get(CSRF_COOKIE) {
        let value = existing.value().to_string();
        return (jar, value);
    }
    let token = crypto::random_token(24);
    let cookie = Cookie::build((CSRF_COOKIE, token.clone()))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Lax)
        .path("/")
        .build();
    (jar.add(cookie), token)
}

pub(super) fn csrf_ok(jar: &CookieJar, submitted: &str) -> bool {
    jar.get(CSRF_COOKIE).is_some_and(|cookie| {
        !submitted.is_empty() && crypto::equal(cookie.value().as_bytes(), submitted.as_bytes())
    })
}

pub(super) fn csrf_failed() -> Response {
    (
        StatusCode::FORBIDDEN,
        html::plain_error("Page expired", "Go back, reload the page and try again."),
    )
        .into_response()
}

/// Only paths on this domain, so a link can never send someone elsewhere.
pub(super) fn safe_return(value: Option<&str>) -> String {
    match value {
        Some(path)
            if path.starts_with('/')
                && !path.starts_with("//")
                && !path.contains('\\')
                && !path.chars().any(char::is_control) =>
        {
            path.to_string()
        }
        _ => "/account".to_string(),
    }
}

pub(super) fn limited(state: &State, key: String, limit: u32, window: std::time::Duration) -> bool {
    !state.limiter.allow(&key, limit, window)
}

/// This browser's mark for the links it asks for, set the first time.
fn asker(state: &State, jar: CookieJar) -> (CookieJar, String) {
    let token = jar
        .get(ASK_COOKIE)
        .map(|cookie| cookie.value().to_string())
        .filter(|value| value.len() >= 40)
        .unwrap_or_else(|| crypto::random_token(32));
    let cookie = Cookie::build((ASK_COOKIE, token.clone()))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Lax)
        .path("/")
        .max_age(time::Duration::minutes(30))
        .build();
    (jar.add(cookie), token)
}

/// Start a session and set its cookie.
pub(super) async fn open_session(
    state: &State,
    app: &App,
    jar: CookieJar,
    client: &Client,
    signed_in: SignedIn<'_>,
) -> sqlx::Result<CookieJar> {
    let method = signed_in.method;
    let (_, token) = steps::start_session(state, app, client, signed_in).await?;
    let last_used = Cookie::build((LAST_USED_COOKIE, method_tag(method).to_string()))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Lax)
        .path("/")
        .max_age(time::Duration::days(400))
        .build();
    Ok(jar.add(session_cookie(state, app, token)).add(last_used))
}

/// The first factor is done: ask for the second when this person has one,
/// otherwise sign them in and continue to `return_to`.
pub(super) async fn finish_sign_in(
    state: &State,
    app: &App,
    jar: CookieJar,
    client: &Client,
    user: &User,
    method: &str,
    return_to: &str,
) -> Response {
    match second_factor::status(&state.db, &app.id, &user.id).await {
        Ok(None) => {}
        Ok(Some(_)) => {
            return super::two_factor::ask(state, app, jar, user, method, return_to).await;
        }
        Err(error) => return server_error(error.into()),
    }
    let signed_in = SignedIn {
        user,
        method,
        second: None,
        two_factor: false,
    };
    match open_session(state, app, jar, client, signed_in).await {
        Ok(jar) => (jar, Redirect::to(return_to)).into_response(),
        Err(error) => server_error(error.into()),
    }
}

/// The sign-in method a "Last used" badge points at.
fn method_tag(method: &str) -> &'static str {
    match method {
        "google" => "google",
        "github" => "github",
        "email_code" => "email_code",
        "email_link" => "email_link",
        "passkey" => "passkey",
        _ => "password",
    }
}

fn last_used(jar: &CookieJar) -> Option<&'static str> {
    jar.get(LAST_USED_COOKIE)
        .map(|cookie| method_tag(cookie.value()))
}

pub(super) fn server_error(error: anyhow::Error) -> Response {
    tracing::error!(?error, "hosted page error");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        html::plain_error("Something went wrong", "Try again in a moment."),
    )
        .into_response()
}

pub(super) fn with_jar(jar: CookieJar, body: Html<String>) -> Response {
    (jar, body).into_response()
}

// ---------------------------------------------------------------- sign in

#[derive(Deserialize, Default)]
struct PageParams {
    return_to: Option<String>,
    email: Option<String>,
    error: Option<String>,
    notice: Option<String>,
    fresh: Option<String>,
    /// The token in an invitation link.
    invite: Option<String>,
}

fn render_sign_in(
    app: &App,
    csrf: &str,
    return_to: &str,
    email: &str,
    error: Option<&str>,
    notice: Option<&str>,
    last: Option<&str>,
) -> Html<String> {
    views::sign_in(
        &Ctx {
            app,
            csrf,
            return_to,
        },
        email,
        error,
        notice,
        last,
    )
}

async fn sign_in_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    if params.fresh.is_none() {
        match current_session(&state, &app, &jar).await {
            Ok(Some(_)) => return Redirect::to(&return_to).into_response(),
            Ok(None) => {}
            Err(error) => return server_error(error),
        }
    }
    let last = last_used(&jar);
    let (jar, token) = csrf(&state, jar);
    with_jar(
        jar,
        render_sign_in(
            &app,
            &token,
            &return_to,
            params.email.as_deref().unwrap_or(""),
            params.error.as_deref(),
            params.notice.as_deref(),
            last,
        ),
    )
}

#[derive(Deserialize)]
struct SignInForm {
    csrf: String,
    return_to: Option<String>,
    email: String,
    password: Option<String>,
}

async fn sign_in_password(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<SignInForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let last = last_used(&jar);
    let (jar, token) = csrf(&state, jar);
    let again = |jar: CookieJar, message: &str| {
        with_jar(
            jar,
            render_sign_in(
                &app,
                &token,
                &return_to,
                &form.email,
                Some(message),
                None,
                last,
            ),
        )
    };
    let (jar, browser) = asker(&state, jar);
    let password = form.password.clone().unwrap_or_default();
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: &browser,
        return_to: &return_to,
    };
    match steps::password(context, &form.email, password).await {
        Ok(Step::Refused(message)) => again(jar, &message),
        Ok(Step::CheckEmail(email)) => (jar, to_verify_email(&email, &return_to)).into_response(),
        Ok(Step::Passed { user, method }) => {
            finish_sign_in(&state, &app, jar, &client, &user, method, &return_to).await
        }
        Err(error) => server_error(error),
    }
}

/// On to typing the code that proves an address.
fn to_verify_email(email: &str, return_to: &str) -> Redirect {
    Redirect::to(&format!(
        "/verify-email?email={}&return_to={}",
        q(email),
        q(return_to)
    ))
}

// ---------------------------------------------------------- email codes

fn render_code(
    app: &App,
    csrf: &str,
    kind: CodeFor,
    email: &str,
    return_to: &str,
    error: Option<&str>,
    notice: Option<&str>,
) -> Html<String> {
    views::code(
        &Ctx {
            app,
            csrf,
            return_to,
        },
        kind,
        email,
        error,
        notice,
    )
}

async fn sign_in_code_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let Some(email) = params.email.as_deref().and_then(normalize_email) else {
        return Redirect::to(&format!("/sign-in?return_to={}", q(&return_to))).into_response();
    };
    let (jar, token) = csrf(&state, jar);
    with_jar(
        jar,
        render_code(
            &app,
            &token,
            CodeFor::SignIn,
            &email,
            &return_to,
            params.error.as_deref(),
            params.notice.as_deref(),
        ),
    )
}

#[derive(Deserialize)]
struct EmailForm {
    csrf: String,
    return_to: Option<String>,
    email: String,
}

/// Send a sign-in code. New addresses get one too when they may sign up,
/// so the same page shows whether or not an account exists.
async fn sign_in_code_start(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<EmailForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let back = |message: &str| {
        Redirect::to(&format!(
            "/sign-in?return_to={}&email={}&error={}",
            q(&return_to),
            q(&form.email),
            q(message)
        ))
        .into_response()
    };
    let (jar, browser) = asker(&state, jar);
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: &browser,
        return_to: &return_to,
    };
    match steps::send_sign_in_code(context, &form.email).await {
        Ok(Err(message)) => back(&message),
        Ok(Ok(email)) => {
            let next = format!(
                "/sign-in/code?email={}&return_to={}",
                q(&email),
                q(&return_to)
            );
            (jar, Redirect::to(&next)).into_response()
        }
        Err(error) => server_error(error),
    }
}

#[derive(Deserialize)]
struct CodeForm {
    csrf: String,
    return_to: Option<String>,
    email: String,
    code: String,
}

async fn sign_in_code_verify(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<CodeForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let Some(email) = normalize_email(&form.email) else {
        return Redirect::to("/sign-in").into_response();
    };
    let retry = |message: &str| {
        Redirect::to(&format!(
            "/sign-in/code?email={}&return_to={}&error={}",
            q(&email),
            q(&return_to),
            q(message)
        ))
        .into_response()
    };
    if !app.settings.methods.email_code {
        return retry("Open the link in the email to sign in.");
    }
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: "",
        return_to: &return_to,
    };
    match steps::check_sign_in_code(context, &email, &form.code).await {
        Ok(Step::Passed { user, method }) => {
            finish_sign_in(&state, &app, jar, &client, &user, method, &return_to).await
        }
        Ok(Step::Refused(message)) => retry(&message),
        Ok(Step::CheckEmail(_)) => Redirect::to("/sign-in").into_response(),
        Err(error) => server_error(error),
    }
}

// ---------------------------------------------------------------- sign up

fn render_sign_up(
    app: &App,
    csrf: &str,
    return_to: &str,
    typed: views::SignUpFields,
    error: Option<&str>,
) -> Html<String> {
    views::sign_up(
        &Ctx {
            app,
            csrf,
            return_to,
        },
        typed,
        error,
    )
}

/// A name as typed, tidied. None when there isn't one.
pub(super) fn tidy_name(typed: Option<&str>) -> Option<String> {
    typed
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| name.chars().take(100).collect())
}

async fn sign_up_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let invited = match &params.invite {
        Some(token) => match invitations::email_for(&state.db, &app.id, token).await {
            Ok(email) => email,
            Err(error) => return server_error(error.into()),
        },
        None => None,
    };
    if invited.is_none() && app.settings.restrictions.mode == SignUpMode::Waitlist {
        return Redirect::to(&format!("/waitlist?return_to={}", q(&return_to))).into_response();
    }
    let (jar, token) = csrf(&state, jar);
    with_jar(
        jar,
        render_sign_up(
            &app,
            &token,
            &return_to,
            views::SignUpFields {
                email: invited.as_deref().or(params.email.as_deref()).unwrap_or(""),
                invited: invited.is_some(),
                ..Default::default()
            },
            params.error.as_deref(),
        ),
    )
}

#[derive(Deserialize)]
struct SignUpForm {
    csrf: String,
    return_to: Option<String>,
    email: String,
    password: String,
    name: Option<String>,
    username: Option<String>,
}

async fn sign_up(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<SignUpForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let (jar, token) = csrf(&state, jar);
    let name = tidy_name(form.name.as_deref());
    let again = |jar: CookieJar, message: &str| {
        with_jar(
            jar,
            render_sign_up(
                &app,
                &token,
                &return_to,
                views::SignUpFields {
                    email: &form.email,
                    name: name.as_deref().unwrap_or(""),
                    username: form.username.as_deref().unwrap_or(""),
                    invited: false,
                },
                Some(message),
            ),
        )
    };
    let (jar, browser) = asker(&state, jar);
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: &browser,
        return_to: &return_to,
    };
    let new = SignUp {
        email: &form.email,
        password: &form.password,
        name: name.as_deref(),
        username: form.username.as_deref(),
    };
    match steps::sign_up(context, new).await {
        Ok(Step::Refused(message)) => again(jar, &message),
        Ok(Step::CheckEmail(email)) => (jar, to_verify_email(&email, &return_to)).into_response(),
        Ok(Step::Passed { user, method }) => {
            finish_sign_in(&state, &app, jar, &client, &user, method, &return_to).await
        }
        Err(error) => server_error(error),
    }
}

async fn verify_email_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let Some(email) = params.email.as_deref().and_then(normalize_email) else {
        return Redirect::to("/sign-in").into_response();
    };
    let (jar, token) = csrf(&state, jar);
    with_jar(
        jar,
        render_code(
            &app,
            &token,
            CodeFor::VerifyEmail,
            &email,
            &return_to,
            params.error.as_deref(),
            params.notice.as_deref(),
        ),
    )
}

async fn verify_email(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<CodeForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let Some(email) = normalize_email(&form.email) else {
        return Redirect::to("/sign-in").into_response();
    };
    let retry = |message: &str| {
        Redirect::to(&format!(
            "/verify-email?email={}&return_to={}&error={}",
            q(&email),
            q(&return_to),
            q(message)
        ))
        .into_response()
    };
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: "",
        return_to: &return_to,
    };
    match steps::verify_email(context, &email, &form.code).await {
        Ok(Step::Passed { user, method }) => {
            finish_sign_in(&state, &app, jar, &client, &user, method, &return_to).await
        }
        Ok(Step::Refused(message)) => retry(&message),
        Ok(Step::CheckEmail(_)) => Redirect::to("/sign-in").into_response(),
        Err(error) => server_error(error),
    }
}

async fn verify_email_resend(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<EmailForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let Some(email) = normalize_email(&form.email) else {
        return Redirect::to("/sign-in").into_response();
    };
    let (jar, browser) = asker(&state, jar);
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: &browser,
        return_to: &return_to,
    };
    if let Err(error) = steps::resend_verification(context, &email).await {
        return server_error(error);
    }
    let next = format!(
        "/verify-email?email={}&return_to={}&notice={}",
        q(&email),
        q(&return_to),
        q("If a code was due, a new one is on its way.")
    );
    (jar, Redirect::to(&next)).into_response()
}

// ------------------------------------------------------ password reset

async fn forgot_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let (jar, token) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &token,
        return_to: &return_to,
    };
    let page = views::forgot(
        &ctx,
        params.email.as_deref().unwrap_or(""),
        params.error.as_deref(),
    );
    with_jar(jar, page)
}

async fn forgot(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<EmailForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let Some(email) = normalize_email(&form.email) else {
        return Redirect::to(&format!(
            "/forgot-password?return_to={}&error={}",
            q(&return_to),
            q("Enter a valid email address.")
        ))
        .into_response();
    };
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: "",
        return_to: &return_to,
    };
    if let Err(error) = steps::forgot_password(context, &email).await {
        return server_error(error);
    }
    Redirect::to(&format!(
        "/reset-password?email={}&return_to={}",
        q(&email),
        q(&return_to)
    ))
    .into_response()
}

fn render_reset(
    app: &App,
    csrf: &str,
    email: &str,
    return_to: &str,
    error: Option<&str>,
) -> Html<String> {
    views::reset(
        &Ctx {
            app,
            csrf,
            return_to,
        },
        email,
        error,
    )
}

async fn reset_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let Some(email) = params.email.as_deref().and_then(normalize_email) else {
        return Redirect::to("/forgot-password").into_response();
    };
    let (jar, token) = csrf(&state, jar);
    with_jar(
        jar,
        render_reset(&app, &token, &email, &return_to, params.error.as_deref()),
    )
}

#[derive(Deserialize)]
struct ResetForm {
    csrf: String,
    return_to: Option<String>,
    email: String,
    code: String,
    password: String,
}

async fn reset(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ResetForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let (jar, token) = csrf(&state, jar);
    let Some(email) = normalize_email(&form.email) else {
        return Redirect::to("/forgot-password").into_response();
    };
    let again = |jar: CookieJar, message: &str| {
        with_jar(
            jar,
            render_reset(&app, &token, &email, &return_to, Some(message)),
        )
    };
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: "",
        return_to: &return_to,
    };
    match steps::reset_password(context, &email, &form.code, &form.password).await {
        Ok(Step::Passed { user, method }) => {
            finish_sign_in(&state, &app, jar, &client, &user, method, &return_to).await
        }
        Ok(Step::Refused(message)) => again(jar, &message),
        Ok(Step::CheckEmail(_)) => Redirect::to("/sign-in").into_response(),
        Err(error) => server_error(error),
    }
}

// ------------------------------------------------- Google and GitHub

#[derive(Deserialize)]
struct StartParams {
    return_to: Option<String>,
    link: Option<String>,
}

async fn provider_start(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Path(name): Path<String>,
    Query(params): Query<StartParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let Some(provider) = Provider::parse(&name).filter(|provider| provider.enabled(&app)) else {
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
    let connection = match providers::connection(&state, &app, provider).await {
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
    let saved = sqlx::query(
        "INSERT INTO oauth_states (state_hash, app_id, provider, code_verifier, return_to, link_user_id, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6, now() + interval '10 minutes')",
    )
    .bind(crypto::sha256(state_param.as_bytes()))
    .bind(&app.id)
    .bind(provider.as_str())
    .bind(&verifier)
    .bind(&return_to)
    .bind(link_user_id)
    .execute(&state.db)
    .await;
    if let Err(error) = saved {
        return server_error(error.into());
    }
    let binding = Cookie::build((OAUTH_COOKIE, state_param.clone()))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Lax)
        .path("/oauth")
        .max_age(time::Duration::minutes(10))
        .build();
    (
        jar.add(binding),
        Redirect::to(&providers::authorize_url(
            &state,
            provider,
            &connection.credentials,
            &connection.redirect_uri,
            &state_param,
            &crypto::pkce_challenge(&verifier),
        )),
    )
        .into_response()
}

#[derive(Deserialize)]
struct CallbackParams {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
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
    let (Some(provider), Some(state_param)) = (Provider::parse(&name), &params.state) else {
        return lost();
    };
    let slug: Result<Option<String>, _> = sqlx::query_scalar(
        "SELECT a.slug FROM oauth_states s JOIN apps a ON a.id = s.app_id \
         WHERE s.state_hash = $1 AND s.provider = $2 AND s.expires_at > now()",
    )
    .bind(crypto::sha256(state_param.as_bytes()))
    .bind(provider.as_str())
    .fetch_optional(&state.db)
    .await;
    match slug {
        Ok(Some(slug)) => Redirect::to(&format!(
            "{}?{}",
            providers::own_callback(&state, &slug, provider),
            query.unwrap_or_default()
        ))
        .into_response(),
        Ok(None) => lost(),
        Err(error) => server_error(error.into()),
    }
}

async fn provider_callback(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Path(name): Path<String>,
    Query(params): Query<CallbackParams>,
) -> Response {
    let Some(provider) = Provider::parse(&name).filter(|provider| provider.enabled(&app)) else {
        return Redirect::to("/sign-in").into_response();
    };
    let fail =
        |message: &str| Redirect::to(&format!("/sign-in?error={}", q(message))).into_response();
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
    let saved: Option<(String, String, Option<String>)> = match sqlx::query_as(
        "DELETE FROM oauth_states WHERE state_hash = $1 AND app_id = $2 AND provider = $3 AND expires_at > now() \
         RETURNING code_verifier, return_to, link_user_id",
    )
    .bind(crypto::sha256(state_param.as_bytes()))
    .bind(&app.id)
    .bind(provider.as_str())
    .fetch_optional(&state.db)
    .await
    {
        Ok(saved) => saved,
        Err(error) => return server_error(error.into()),
    };
    let Some((verifier, return_to, link_user_id)) = saved else {
        return fail("Sign-in took too long or was already used. Try again.");
    };
    // Started from a form inside the app itself: that's where a failure belongs.
    let fail = |message: &str| {
        if super::oidc::came_from_app(&return_to) {
            let back = format!("{return_to}&provider_error={}", q(message));
            return Redirect::to(&back).into_response();
        }
        fail(message)
    };
    if params.error.is_some() {
        return fail(&format!("{} sign-in was cancelled.", provider.label()));
    }
    let Some(code) = params.code.as_deref() else {
        return fail("Sign-in was interrupted. Try again.");
    };
    let connection = match providers::connection(&state, &app, provider).await {
        Ok(Some(connection)) => connection,
        Ok(None) => return fail("This sign-in method is not set up."),
        Err(error) => return server_error(error),
    };
    let profile = match providers::profile(
        &state,
        provider,
        &connection.credentials,
        code,
        &connection.redirect_uri,
        &verifier,
    )
    .await
    {
        Ok(profile) => profile,
        Err(error) => {
            tracing::warn!(
                ?error,
                provider = provider.as_str(),
                "provider sign-in failed"
            );
            return fail(&format!(
                "{} didn't confirm the sign-in. Try again.",
                provider.label()
            ));
        }
    };
    let verified_email = profile
        .email
        .as_deref()
        .filter(|_| profile.email_verified)
        .and_then(normalize_email);

    // Linking from the account page: attach to the signed-in user.
    if let Some(user_id) = link_user_id {
        let outcome =
            match users::by_provider(&state.db, &app.id, provider.as_str(), &profile.subject).await
            {
                Ok(Some(owner)) if owner.id == user_id => Ok(()),
                Ok(Some(_)) => {
                    return Redirect::to(&format!(
                        "/account?error={}",
                        q(&format!(
                            "That {} account is already linked to another user.",
                            provider.label()
                        ))
                    ))
                    .into_response();
                }
                Ok(None) => {
                    async {
                        let mut tx = state.db.begin().await?;
                        users::link_provider(
                            &mut tx,
                            &app.id,
                            &user_id,
                            provider.as_str(),
                            &profile.subject,
                            verified_email.as_deref(),
                        )
                        .await?;
                        tx.commit().await?;
                        anyhow::Ok(())
                    }
                    .await
                }
                Err(error) => Err(error.into()),
            };
        if let Err(error) = outcome {
            return server_error(error);
        }
        audit::log(
            &state.db,
            &app.id,
            Some(&user_id),
            "identity.linked",
            &client,
            json!({ "provider": provider.as_str() }),
        )
        .await;
        return Redirect::to(&format!(
            "/account?notice={}",
            q(&format!("{} is linked.", provider.label()))
        ))
        .into_response();
    }

    let user = match users::by_provider(&state.db, &app.id, provider.as_str(), &profile.subject)
        .await
    {
        Ok(Some(user)) => user,
        Ok(None) => {
            let Some(email) = verified_email else {
                return fail(&format!(
                    "Your {} account has no verified email address.",
                    provider.label()
                ));
            };
            match users::by_email(&state.db, &app.id, &email).await {
                Ok(Some(user)) => {
                    // Same verified address: the same person. If the account was
                    // never verified, its password may be someone else's, so it goes.
                    let outcome = async {
                        if !user.email_verified {
                            claim_unverified(&state, &app, &user.id).await?;
                        }
                        let mut tx = state.db.begin().await?;
                        users::link_provider(
                            &mut tx,
                            &app.id,
                            &user.id,
                            provider.as_str(),
                            &profile.subject,
                            Some(&email),
                        )
                        .await?;
                        tx.commit().await?;
                        anyhow::Ok(())
                    }
                    .await;
                    if let Err(error) = outcome {
                        return server_error(error);
                    }
                    audit::log(
                        &state.db,
                        &app.id,
                        Some(&user.id),
                        "identity.linked",
                        &client,
                        json!({ "provider": provider.as_str(), "automatic": true }),
                    )
                    .await;
                    user
                }
                Ok(None) => {
                    match restrictions::refusal(&state.db, &app, &email).await {
                        Ok(None) => {}
                        // They've just proved who they are, so put them on the list.
                        Ok(Some(_))
                            if app.settings.restrictions.mode == SignUpMode::Waitlist
                                && restrictions::blocked(&app.settings, &email).is_none() =>
                        {
                            return match invitations::ask(&state.db, &app.id, &email).await {
                                Ok(added) => {
                                    if added {
                                        let data = json!({ "email": email });
                                        let action = "waitlist.joined";
                                        audit::log(&state.db, &app.id, None, action, &client, data)
                                            .await;
                                    }
                                    super::waitlist::joined(&return_to)
                                }
                                Err(error) => server_error(error.into()),
                            };
                        }
                        Ok(Some(reason)) => return fail(reason),
                        Err(error) => return server_error(error.into()),
                    }
                    let created = async {
                        let mut tx = state.db.begin().await?;
                        let user = users::create(
                            &mut tx,
                            &app.id,
                            &email,
                            true,
                            profile.name.as_deref(),
                            profile.image_url.as_deref(),
                        )
                        .await?;
                        users::link_provider(
                            &mut tx,
                            &app.id,
                            &user.id,
                            provider.as_str(),
                            &profile.subject,
                            Some(&email),
                        )
                        .await?;
                        tx.commit().await?;
                        anyhow::Ok(user)
                    }
                    .await;
                    match created {
                        Ok(user) => {
                            audit::log(
                                &state.db,
                                &app.id,
                                Some(&user.id),
                                "user.created",
                                &client,
                                json!({ "method": provider.as_str() }),
                            )
                            .await;
                            user
                        }
                        Err(error) => return server_error(error),
                    }
                }
                Err(error) => return server_error(error.into()),
            }
        }
        Err(error) => return server_error(error.into()),
    };
    if user.banned {
        return fail("This account can't sign in.");
    }
    let _ = sqlx::query("UPDATE identities SET last_used_at = now() WHERE app_id = $1 AND kind = $2 AND provider_subject = $3")
        .bind(&app.id)
        .bind(provider.as_str())
        .bind(&profile.subject)
        .execute(&state.db)
        .await;
    finish_sign_in(
        &state,
        &app,
        jar,
        &client,
        &user,
        provider.as_str(),
        &return_to,
    )
    .await
}

// ---------------------------------------------------------------- account

pub(super) async fn require_session(
    state: &State,
    app: &App,
    jar: &CookieJar,
) -> Result<(Session, User), Response> {
    match current_session(state, app, jar).await {
        Ok(Some(found)) => Ok(found),
        Ok(None) => {
            Err(Redirect::to(&format!("/sign-in?return_to={}", q("/account"))).into_response())
        }
        Err(error) => Err(server_error(error)),
    }
}

async fn account_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let (jar, token) = csrf(&state, jar);
    let identities = match users::identities(&state.db, &app.id, &user.id).await {
        Ok(identities) => identities,
        Err(error) => return server_error(error.into()),
    };
    let sessions = match sessions::list_for_user(&state.db, &app.id, &user.id).await {
        Ok(list) => list,
        Err(error) => return server_error(error.into()),
    };
    let passkeys = match passkeys::list(&state.db, &app.id, &user.id).await {
        Ok(list) => list,
        Err(error) => return server_error(error.into()),
    };
    let two_factor = match second_factor::status(&state.db, &app.id, &user.id).await {
        Ok(status) => status,
        Err(error) => return server_error(error.into()),
    };
    let page = views::account(
        &app,
        &token,
        views::AccountView {
            user: &user,
            identities: &identities,
            sessions: &sessions,
            passkeys: &passkeys,
            two_factor: two_factor.as_ref(),
            current_session: &session.id,
            recent: session.is_recent(),
            error: params.error.as_deref(),
            notice: params.notice.as_deref(),
        },
    );
    with_jar(jar, page)
}

/// Check that the person at the keyboard is the account's owner before a
/// change to how it's signed in to: they signed in moments ago, or they know
/// the password.
pub(super) async fn prove(
    state: &State,
    app: &App,
    session: &Session,
    user: &User,
    password: Option<&str>,
    notice: &str,
) -> Result<(), Response> {
    if session.is_recent() {
        return Ok(());
    }
    let stored = users::password_hash(&state.db, &app.id, &user.id)
        .await
        .map_err(|error| server_error(error.into()))?
        .filter(|_| app.settings.methods.password);
    if stored.is_none() {
        return Err(sign_in_again(notice));
    }
    if limited(state, format!("password:{}", user.id), 10, TEN_MINUTES) {
        return Err(to_account(
            Some("Too many attempts. Wait a few minutes and try again."),
            None,
        ));
    }
    let password = password.unwrap_or_default().to_string();
    if crypto::verify_password(password, stored)
        .await
        .unwrap_or(false)
    {
        Ok(())
    } else {
        Err(to_account(
            Some("Your current password is incorrect."),
            None,
        ))
    }
}

/// Tell someone a backup code was used, in case it wasn't them.
pub(super) async fn tell_backup_used(state: &State, app: &App, user: &User) {
    tell(
        state,
        app,
        user,
        "Backup code used",
        "Someone signed in with a backup code",
    )
    .await;
}

/// Tell someone their sign-in changed. The change is done, so an email that
/// fails to send must not undo it.
pub(super) async fn tell(state: &State, app: &App, user: &User, subject: &str, what: &str) {
    let Some(address) = user.email.as_deref().filter(|_| user.email_verified) else {
        return;
    };
    let notice = email::security_change(app.display_name(), subject, what);
    if let Err(error) = email::send(state, app, address, &notice).await {
        tracing::warn!(?error, "security notice failed to send");
    }
}

/// Back through sign-in, for changes that need a fresh one.
pub(super) fn sign_in_again(notice: &str) -> Response {
    Redirect::to(&format!(
        "/sign-in?fresh=1&return_to={}&notice={}",
        q("/account"),
        q(notice)
    ))
    .into_response()
}

pub(super) fn to_account(error: Option<&str>, notice: Option<&str>) -> Response {
    let mut url = "/account".to_string();
    if let Some(error) = error {
        url.push_str(&format!("?error={}", q(error)));
    } else if let Some(notice) = notice {
        url.push_str(&format!("?notice={}", q(notice)));
    }
    Redirect::to(&url).into_response()
}

#[derive(Deserialize)]
pub(super) struct CsrfForm {
    pub csrf: String,
}

#[derive(Deserialize)]
struct ProfileForm {
    csrf: String,
    name: Option<String>,
    image_url: Option<String>,
}

async fn account_profile(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Form(form): Form<ProfileForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (_, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let name = tidy_name(form.name.as_deref());
    let image = form
        .image_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty());
    if image.is_some_and(|url| !url.starts_with("https://") || url.len() > 2048) {
        return to_account(Some("Use an https:// address for the picture."), None);
    }
    match users::update_profile(&state.db, &app.id, &user.id, name.as_deref(), image).await {
        Ok(()) => to_account(None, Some("Profile saved.")),
        Err(error) => server_error(error.into()),
    }
}

#[derive(Deserialize)]
struct UsernameForm {
    csrf: String,
    username: String,
}

async fn account_username(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<UsernameForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (_, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    if !app.settings.methods.username {
        return to_account(Some("This app doesn't use usernames."), None);
    }
    if limited(&state, format!("username:{}", user.id), 10, TEN_MINUTES) {
        return to_account(
            Some("Too many attempts. Wait a few minutes and try again."),
            None,
        );
    }
    let username = match users::normalize_username(&form.username) {
        Ok(username) => username,
        Err(reason) => return to_account(Some(reason), None),
    };
    if user.username.as_deref() == Some(username.as_str()) {
        return to_account(None, Some("That's already your username."));
    }
    match users::set_username(&state.db, &app.id, &user.id, &username).await {
        Ok(true) => {
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "username.changed",
                &client,
                json!({ "from": user.username, "to": username }),
            )
            .await;
            to_account(None, Some("Username saved."))
        }
        Ok(false) => to_account(Some("That username is taken. Try another."), None),
        Err(error) => server_error(error.into()),
    }
}

#[derive(Deserialize)]
struct PasswordForm {
    csrf: String,
    current_password: Option<String>,
    new_password: String,
}

async fn account_password(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<PasswordForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    if limited(&state, format!("password:{}", user.id), 10, TEN_MINUTES) {
        return to_account(
            Some("Too many attempts. Wait a few minutes and try again."),
            None,
        );
    }
    let stored = match users::password_hash(&state.db, &app.id, &user.id).await {
        Ok(stored) => stored,
        Err(error) => return server_error(error.into()),
    };
    if stored.is_some() {
        let current = form.current_password.unwrap_or_default();
        if !crypto::verify_password(current, stored)
            .await
            .unwrap_or(false)
        {
            return to_account(Some("Your current password is incorrect."), None);
        }
    } else if !session.is_recent() {
        return sign_in_again("Sign in again to set a password.");
    }
    if let Some(reason) = restrictions::password_refusal(
        &app.settings,
        &state.http,
        state.config.leaked_password_check,
        &state.config.leaked_password_url,
        &form.new_password,
    )
    .await
    {
        return to_account(Some(&reason), None);
    }
    let outcome = async {
        let hash = crypto::hash_password(form.new_password.clone()).await?;
        let mut tx = state.db.begin().await?;
        users::set_password(&mut tx, &app.id, &user.id, &hash).await?;
        tx.commit().await?;
        sessions::revoke_all(&state.db, &app.id, &user.id, Some(&session.id)).await?;
        anyhow::Ok(())
    }
    .await;
    if let Err(error) = outcome {
        return server_error(error);
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "password.changed",
        &client,
        json!({}),
    )
    .await;
    to_account(None, Some("Password saved. Other devices were signed out."))
}

/// Codes for a change belong to the person asking as well as the address, so
/// two people asking for the same one can't use each other's.
fn change_target(user: &User, email: &str) -> String {
    format!("{}:{email}", user.id)
}

fn to_change_email(email: &str, error: Option<&str>, notice: Option<&str>) -> Response {
    let mut url = format!("/account/email?email={}", q(email));
    if let Some(error) = error {
        url.push_str(&format!("&error={}", q(error)));
    } else if let Some(notice) = notice {
        url.push_str(&format!("&notice={}", q(notice)));
    }
    Redirect::to(&url).into_response()
}

/// Send the code for a change. An address another account uses gets a notice
/// instead, and the page says the same either way.
async fn send_change_code(
    state: &State,
    app: &App,
    user: &User,
    email: &str,
) -> anyhow::Result<()> {
    let taken = users::by_email(&state.db, &app.id, email).await?.is_some();
    let started = verify::start(
        &state.db,
        &state.config.code_secret,
        Ask {
            app_id: &app.id,
            purpose: Purpose::ChangeEmail,
            target: &change_target(user, email),
            link_for: None,
            data: json!({}),
        },
    )
    .await?;
    if let Started::Sent { code, .. } = started {
        let message = if taken {
            email::address_in_use(app.display_name())
        } else {
            email::code(app.display_name(), Purpose::ChangeEmail.as_str(), &code)
        };
        email::send(state, app, email, &message).await?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct ChangeEmailForm {
    csrf: String,
    email: String,
    current_password: Option<String>,
}

/// Step one: prove it's you, then we write to the new address.
async fn change_email(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ChangeEmailForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let stored = match users::password_hash(&state.db, &app.id, &user.id).await {
        Ok(stored) => stored.filter(|_| app.settings.methods.password),
        Err(error) => return server_error(error.into()),
    };
    if stored.is_some() {
        if limited(&state, format!("password:{}", user.id), 10, TEN_MINUTES) {
            return to_account(
                Some("Too many attempts. Wait a few minutes and try again."),
                None,
            );
        }
        let current = form.current_password.unwrap_or_default();
        if !crypto::verify_password(current, stored)
            .await
            .unwrap_or(false)
        {
            return to_account(Some("Your current password is incorrect."), None);
        }
    } else if !session.is_recent() {
        return sign_in_again("Sign in again to change your email.");
    }
    let Some(email) = normalize_email(&form.email) else {
        return to_account(Some("Enter a valid email address."), None);
    };
    if user.email.as_deref() == Some(email.as_str()) {
        return to_account(Some("That's already your email address."), None);
    }
    match restrictions::refusal(&state.db, &app, &email).await {
        Ok(None) => {}
        Ok(Some(_)) => {
            return to_account(Some("This app doesn't accept that email address."), None);
        }
        Err(error) => return server_error(error.into()),
    }
    if limited(&state, format!("code:ip:{}", client.key()), 20, TEN_MINUTES)
        || limited(&state, format!("code:{}:{email}", app.id), 5, TEN_MINUTES)
        || limited(&state, format!("code:user:{}", user.id), 5, TEN_MINUTES)
    {
        return to_account(
            Some("Too many codes requested. Wait a few minutes and try again."),
            None,
        );
    }
    match send_change_code(&state, &app, &user, &email).await {
        Ok(()) => to_change_email(&email, None, None),
        Err(error) => server_error(error),
    }
}

async fn change_email_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    if let Err(response) = require_session(&state, &app, &jar).await {
        return response;
    }
    let Some(email) = params.email.as_deref().and_then(normalize_email) else {
        return to_account(None, None);
    };
    let (jar, token) = csrf(&state, jar);
    with_jar(
        jar,
        render_code(
            &app,
            &token,
            CodeFor::ChangeEmail,
            &email,
            "/account",
            params.error.as_deref(),
            params.notice.as_deref(),
        ),
    )
}

/// Step two: the code proves the new address, so the account moves to it.
async fn change_email_verify(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<CodeForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let Some(email) = normalize_email(&form.email) else {
        return to_account(None, None);
    };
    if limited(&state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return to_change_email(
            &email,
            Some("Too many attempts. Wait a minute and try again."),
            None,
        );
    }
    let result = match verify::check(
        &state.db,
        &state.config.code_secret,
        &app.id,
        Purpose::ChangeEmail,
        &change_target(&user, &email),
        &form.code,
    )
    .await
    {
        Ok(result) => result,
        Err(error) => return server_error(error.into()),
    };
    if !matches!(result, Checked::Ok(_)) {
        return to_change_email(&email, Some(code_message(&result)), None);
    }
    match users::change_email(&state.db, &app.id, &user.id, &email).await {
        Ok(true) => {}
        Ok(false) => return to_account(Some("That email address can't be used."), None),
        Err(error) => return server_error(error.into()),
    }
    if let Err(error) = sessions::revoke_all(&state.db, &app.id, &user.id, Some(&session.id)).await
    {
        return server_error(error.into());
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "email.changed",
        &client,
        json!({ "from": user.email, "to": email }),
    )
    .await;
    // The change is done, so a notice that fails to send must not undo it.
    if let Some(old) = user.email.as_deref().filter(|_| user.email_verified) {
        let notice = email::email_changed(app.display_name(), &email);
        if let Err(error) = email::send(&state, &app, old, &notice).await {
            tracing::warn!(?error, "email change notice failed to send");
        }
    }
    to_account(None, Some("Email changed. Other devices were signed out."))
}

async fn change_email_resend(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<EmailForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (_, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let Some(email) = normalize_email(&form.email) else {
        return to_account(None, None);
    };
    // Only for a change already under way: starting one needs proof first.
    let under_way = match verify::pending(
        &state.db,
        &app.id,
        Purpose::ChangeEmail,
        &change_target(&user, &email),
    )
    .await
    {
        Ok(under_way) => under_way,
        Err(error) => return server_error(error.into()),
    };
    if !under_way {
        return to_account(Some("Start the email change again."), None);
    }
    if limited(&state, format!("code:ip:{}", client.key()), 20, TEN_MINUTES)
        || limited(&state, format!("code:{}:{email}", app.id), 5, TEN_MINUTES)
        || limited(&state, format!("code:user:{}", user.id), 5, TEN_MINUTES)
    {
        return to_change_email(
            &email,
            Some("Too many codes requested. Wait a few minutes and try again."),
            None,
        );
    }
    match send_change_code(&state, &app, &user, &email).await {
        Ok(()) => to_change_email(&email, None, Some("A new code is on its way.")),
        Err(error) => server_error(error),
    }
}

async fn account_unlink(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Path(id): Path<String>,
    Form(form): Form<CsrfForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (_, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    match users::remove_way_in(&state.db, &app, &user.id, WayIn::Identity, &id).await {
        Ok(true) => {
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "identity.unlinked",
                &client,
                json!({ "identity_id": id }),
            )
            .await;
            to_account(None, Some("Unlinked."))
        }
        Ok(false) => to_account(
            Some("You need at least one other way to sign in first."),
            None,
        ),
        Err(error) => server_error(error),
    }
}

async fn account_revoke_session(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Path(id): Path<String>,
    Form(form): Form<CsrfForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (_, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    // Only this user's own sessions.
    match sessions::by_id(&state.db, &app.id, &id).await {
        Ok(Some(target)) if target.user_id == user.id => {
            if let Err(error) = sessions::revoke(&state.db, &app.id, &id).await {
                return server_error(error.into());
            }
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "session.revoked",
                &client,
                json!({ "session_id": id, "by": "user" }),
            )
            .await;
            to_account(None, Some("That device was signed out."))
        }
        Ok(_) => to_account(Some("That device is already signed out."), None),
        Err(error) => server_error(error.into()),
    }
}

async fn account_revoke_others(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<CsrfForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    match sessions::revoke_all(&state.db, &app.id, &user.id, Some(&session.id)).await {
        Ok(count) => {
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "session.revoked_all",
                &client,
                json!({ "count": count }),
            )
            .await;
            to_account(None, Some("Other devices were signed out."))
        }
        Err(error) => server_error(error.into()),
    }
}

#[derive(Deserialize)]
struct DeleteForm {
    csrf: String,
    confirm: String,
}

async fn account_delete(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<DeleteForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (_, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    if !form.confirm.trim().eq_ignore_ascii_case("delete") {
        return to_account(Some("Type delete to confirm."), None);
    }
    if let Err(error) = users::delete(&state.db, &app.id, &user.id).await {
        return server_error(error.into());
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "user.deleted",
        &client,
        json!({ "by": "user" }),
    )
    .await;
    (
        jar.add(removal(SESSION_COOKIE)),
        Redirect::to("/sign-in?notice=Your%20account%20was%20deleted."),
    )
        .into_response()
}

#[derive(Deserialize)]
struct SignOutForm {
    csrf: String,
    return_to: Option<String>,
}

async fn sign_out(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<SignOutForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    if let Ok(Some((session, user))) = current_session(&state, &app, &jar).await {
        if let Err(error) = sessions::revoke(&state.db, &app.id, &session.id).await {
            return server_error(error.into());
        }
        audit::log(
            &state.db,
            &app.id,
            Some(&user.id),
            "session.revoked",
            &client,
            json!({ "session_id": session.id, "by": "sign_out" }),
        )
        .await;
    }
    let target = match form.return_to.as_deref() {
        Some(path) => format!("/sign-in?return_to={}", q(&safe_return(Some(path)))),
        None => "/sign-in".to_string(),
    };
    (jar.add(removal(SESSION_COOKIE)), Redirect::to(&target)).into_response()
}
