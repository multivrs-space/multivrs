//! Hosted pages at `<slug>.<base domain>`: sign in, sign up, email codes,
//! email verification, password reset and sign-out. Plain HTML forms, so they work without JavaScript.

use axum::extract::{Query, State as AxState};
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
use crate::providers::Provider;
use crate::sessions::{self, Session};
use crate::steps::{self, Context, SignUp, SignedIn, Step};
use crate::users::{self, User, normalize_email};
use crate::views::{self, CodeFor, Ctx};
use crate::{
    Client, HostApp, State, audit, challenge, crypto, guests, hooks, invitations, second_factor,
};

pub const SESSION_COOKIE: &str = "__mv_session";
/// Which method this browser last signed in with, to mark it next time.
const LAST_USED_COOKIE: &str = "__mv_last";
const CSRF_COOKIE: &str = "__mv_csrf";
/// Marks the browser that asked for an emailed link.
pub(super) const ASK_COOKIE: &str = "__mv_ask";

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

pub(super) fn removal(name: &'static str) -> Cookie<'static> {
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
) -> anyhow::Result<CookieJar> {
    let method = signed_in.method;
    if signed_in.acting.is_none() {
        hooks::before_sign_in(state, app, client, method, signed_in.user).await?;
    }
    let user = match current_session(state, app, &jar).await? {
        Some((_, guest)) if guest.guest && signed_in.acting.is_none() => {
            guests::join(state, app, client, &guest.id, signed_in.user.clone()).await?
        }
        _ => signed_in.user.clone(),
    };
    let signed_in = SignedIn {
        user: &user,
        ..signed_in
    };
    let (_, token) = steps::start_session(state, app, client, signed_in).await?;
    let last_used = Cookie::build((LAST_USED_COOKIE, method_tag(app, method).to_string()))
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
        acting: None,
    };
    match open_session(state, app, jar, client, signed_in).await {
        Ok(jar) => (jar, Redirect::to(return_to)).into_response(),
        Err(error) => server_error(error),
    }
}

/// The sign-in method a "Last used" badge points at.
fn method_tag<'a>(app: &App, method: &'a str) -> &'a str {
    match method {
        "email_code" | "email_link" | "passkey" => method,
        _ if Provider::find(&app.settings, method).is_some() => method,
        "guest" | "sign_in_token" | "acting" => "",
        _ => "password",
    }
}

fn last_used(app: &App, jar: &CookieJar) -> Option<String> {
    jar.get(LAST_USED_COOKIE)
        .map(|cookie| method_tag(app, cookie.value()).to_string())
}

pub(super) fn server_error(error: anyhow::Error) -> Response {
    // Not a fault: the app's own server said no.
    if let Some(message) = hooks::stopped(&error) {
        return Redirect::to(&format!("/sign-in?error={}", q(message))).into_response();
    }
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
pub(super) struct PageParams {
    pub return_to: Option<String>,
    pub email: Option<String>,
    pub error: Option<String>,
    pub notice: Option<String>,
    pub fresh: Option<String>,
    /// The token in an invitation link.
    pub invite: Option<String>,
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
            Ok(Some((_, user))) if !user.guest => return Redirect::to(&return_to).into_response(),
            Ok(_) => {}
            Err(error) => return server_error(error),
        }
    }
    let last = last_used(&app, &jar);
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
            last.as_deref(),
        ),
    )
}

#[derive(Deserialize)]
struct SignInForm {
    csrf: String,
    return_to: Option<String>,
    email: String,
    password: Option<String>,
    proof: Option<String>,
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
    let last = last_used(&app, &jar);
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
                last.as_deref(),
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
        in_app: false,
    };
    match challenge::refusal(&state, &app, form.proof.as_deref()).await {
        Ok(None) => {}
        Ok(Some(message)) => return again(jar, message),
        Err(error) => return server_error(error.into()),
    }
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

pub(super) fn render_code(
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
    proof: Option<String>,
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
    match challenge::refusal(&state, &app, form.proof.as_deref()).await {
        Ok(None) => {}
        Ok(Some(message)) => return back(message),
        Err(error) => return server_error(error.into()),
    }
    let (jar, browser) = asker(&state, jar);
    let context = Context {
        state: &state,
        app: &app,
        client: &client,
        browser: &browser,
        return_to: &return_to,
        in_app: false,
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
        in_app: false,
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
    accepts_terms: Option<String>,
    proof: Option<String>,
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
        in_app: false,
    };
    let new = SignUp {
        email: &form.email,
        password: &form.password,
        name: name.as_deref(),
        username: form.username.as_deref(),
        accepts_terms: form.accepts_terms.is_some(),
    };
    match challenge::refusal(&state, &app, form.proof.as_deref()).await {
        Ok(None) => {}
        Ok(Some(message)) => return again(jar, message),
        Err(error) => return server_error(error.into()),
    }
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
        in_app: false,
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
        in_app: false,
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
        in_app: false,
    };
    match challenge::refusal(&state, &app, form.proof.as_deref()).await {
        Ok(None) => {}
        Ok(Some(message)) => {
            return Redirect::to(&format!(
                "/forgot-password?return_to={}&error={}",
                q(&return_to),
                q(message)
            ))
            .into_response();
        }
        Err(error) => return server_error(error.into()),
    }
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
        in_app: false,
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

// ---------------------------------------------------------------- sign out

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
