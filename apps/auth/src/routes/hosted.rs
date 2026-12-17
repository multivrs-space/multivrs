//! Hosted pages at `<slug>.<base domain>`: sign in, sign up, email codes,
//! email verification, password reset, Google and GitHub, the account page
//! and sign-out. Plain HTML forms, so they work without JavaScript.

use axum::extract::{Path, Query, State as AxState};
use axum::http::StatusCode;
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Router};
use axum_extra::extract::CookieJar;
use axum_extra::extract::cookie::{Cookie, SameSite};
use serde::Deserialize;
use serde_json::json;

use crate::apps::App;
use crate::html::{self, q};
use crate::providers::{self, Provider};
use crate::ratelimit::{MINUTE, TEN_MINUTES};
use crate::restrictions;
use crate::sessions::{self, Session};
use crate::users::{self, User, normalize_email};
use crate::verify::{self, Checked, Purpose, Started};
use crate::views::{self, CodeFor, Ctx};
use crate::{Client, HostApp, State, audit, crypto, email};

pub const SESSION_COOKIE: &str = "__mv_session";
/// Which method this browser last signed in with, to mark it next time.
const LAST_USED_COOKIE: &str = "__mv_last";
const CSRF_COOKIE: &str = "__mv_csrf";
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
        .route("/account", get(account_page))
        .route("/account/profile", post(account_profile))
        .route("/account/password", post(account_password))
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
fn csrf(state: &State, jar: CookieJar) -> (CookieJar, String) {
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

fn csrf_ok(jar: &CookieJar, submitted: &str) -> bool {
    jar.get(CSRF_COOKIE).is_some_and(|cookie| {
        !submitted.is_empty() && crypto::equal(cookie.value().as_bytes(), submitted.as_bytes())
    })
}

fn csrf_failed() -> Response {
    (
        StatusCode::FORBIDDEN,
        html::plain_error("Page expired", "Go back, reload the page and try again."),
    )
        .into_response()
}

/// Only paths on this domain, so a link can never send someone elsewhere.
fn safe_return(value: Option<&str>) -> String {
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

fn limited(state: &State, key: String, limit: u32, window: std::time::Duration) -> bool {
    !state.limiter.allow(&key, limit, window)
}

async fn send_code(state: &State, app: &App, purpose: Purpose, email: &str) -> anyhow::Result<()> {
    if let Started::Code(code) = verify::start(
        &state.db,
        &state.config.code_secret,
        &app.id,
        purpose,
        email,
        json!({}),
    )
    .await?
    {
        let message = email::code(app.display_name(), purpose.as_str(), &code);
        state
            .mailer
            .send(email, &message.subject, &message.text, &message.html)
            .await?;
    }
    Ok(())
}

/// Start a session, set its cookie and continue to `return_to`.
async fn finish_sign_in(
    state: &State,
    app: &App,
    jar: CookieJar,
    client: &Client,
    user: &User,
    method: &str,
    return_to: &str,
) -> Response {
    match sessions::create(
        &state.db,
        app,
        &user.id,
        client.user_agent.as_deref(),
        client.ip.as_deref(),
    )
    .await
    {
        Ok((session, token)) => {
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "session.created",
                client,
                json!({ "method": method, "session_id": session.id }),
            )
            .await;
            let last_used = Cookie::build((LAST_USED_COOKIE, method_tag(method).to_string()))
                .http_only(true)
                .secure(state.config.cookie_secure)
                .same_site(SameSite::Lax)
                .path("/")
                .max_age(time::Duration::days(400))
                .build();
            (
                jar.add(session_cookie(state, app, token)).add(last_used),
                Redirect::to(return_to),
            )
                .into_response()
        }
        Err(error) => server_error(error.into()),
    }
}

/// The sign-in method a "Last used" badge points at.
fn method_tag(method: &str) -> &'static str {
    match method {
        "google" => "google",
        "github" => "github",
        "email_code" => "email_code",
        _ => "password",
    }
}

fn last_used(jar: &CookieJar) -> Option<&'static str> {
    jar.get(LAST_USED_COOKIE)
        .map(|cookie| method_tag(cookie.value()))
}

fn server_error(error: anyhow::Error) -> Response {
    tracing::error!(?error, "hosted page error");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        html::plain_error("Something went wrong", "Try again in a moment."),
    )
        .into_response()
}

fn with_jar(jar: CookieJar, body: Html<String>) -> Response {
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
    if !app.settings.methods.password {
        return again(jar, "Password sign-in is turned off for this app.");
    }
    let Some(email) = normalize_email(&form.email) else {
        return again(jar, "Enter a valid email address.");
    };
    if limited(&state, format!("signin:ip:{}", client.key()), 30, MINUTE)
        || limited(
            &state,
            format!("signin:{}:{email}", app.id),
            10,
            TEN_MINUTES,
        )
    {
        return again(jar, "Too many attempts. Wait a few minutes and try again.");
    }
    let password = form.password.unwrap_or_default();
    let user = match users::by_email(&state.db, &app.id, &email).await {
        Ok(user) => user,
        Err(error) => return server_error(error.into()),
    };
    let stored = match &user {
        Some(user) => users::password_hash(&state.db, &app.id, &user.id)
            .await
            .ok()
            .flatten(),
        None => None,
    };
    let matched = crypto::verify_password(password, stored)
        .await
        .unwrap_or(false);
    let Some(user) = user.filter(|_| matched) else {
        audit::log(
            &state.db,
            &app.id,
            None,
            "sign_in.failed",
            &client,
            json!({ "email": email, "method": "password" }),
        )
        .await;
        return again(jar, "Email or password is incorrect.");
    };
    if user.banned {
        return again(jar, "This account can't sign in.");
    }
    if app.settings.require_email_verification && !user.email_verified {
        if let Err(error) = send_code(&state, &app, Purpose::VerifyEmail, &email).await {
            return server_error(error);
        }
        return Redirect::to(&format!(
            "/verify-email?email={}&return_to={}",
            q(&email),
            q(&return_to)
        ))
        .into_response();
    }
    finish_sign_in(&state, &app, jar, &client, &user, "password", &return_to).await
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
    if !app.settings.methods.email_code {
        return back("Email codes are turned off for this app.");
    }
    let Some(email) = normalize_email(&form.email) else {
        return back("Enter a valid email address.");
    };
    if limited(&state, format!("code:ip:{}", client.key()), 20, TEN_MINUTES)
        || limited(&state, format!("code:{}:{email}", app.id), 5, TEN_MINUTES)
    {
        return back("Too many codes requested. Wait a few minutes and try again.");
    }
    let user = match users::by_email(&state.db, &app.id, &email).await {
        Ok(user) => user,
        Err(error) => return server_error(error.into()),
    };
    match &user {
        Some(user) if user.banned => {}
        Some(_) => {
            if let Err(error) = send_code(&state, &app, Purpose::SignIn, &email).await {
                return server_error(error);
            }
        }
        None => {
            if let Some(reason) = restrictions::sign_up_refusal(&app.settings, &email) {
                return back(reason);
            }
            if let Err(error) = send_code(&state, &app, Purpose::SignIn, &email).await {
                return server_error(error);
            }
        }
    }
    Redirect::to(&format!(
        "/sign-in/code?email={}&return_to={}",
        q(&email),
        q(&return_to)
    ))
    .into_response()
}

#[derive(Deserialize)]
struct CodeForm {
    csrf: String,
    return_to: Option<String>,
    email: String,
    code: String,
}

fn code_message(result: &Checked) -> &'static str {
    match result {
        Checked::Wrong => "That code is incorrect. Check it and try again.",
        _ => "That code has expired or been used too many times. Send a new one.",
    }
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
    if limited(&state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return retry("Too many attempts. Wait a minute and try again.");
    }
    let result = match verify::check(
        &state.db,
        &state.config.code_secret,
        &app.id,
        Purpose::SignIn,
        &email,
        &form.code,
    )
    .await
    {
        Ok(result) => result,
        Err(error) => return server_error(error.into()),
    };
    if !matches!(result, Checked::Ok(_)) {
        audit::log(
            &state.db,
            &app.id,
            None,
            "sign_in.failed",
            &client,
            json!({ "email": email, "method": "email_code" }),
        )
        .await;
        return retry(code_message(&result));
    }
    // The code proves the address, so this both signs in and verifies.
    let user = match users::by_email(&state.db, &app.id, &email).await {
        Ok(Some(user)) => {
            if user.banned {
                return retry("This account can't sign in.");
            }
            if !user.email_verified
                && let Err(error) = claim_unverified(&state, &app, &user.id).await
            {
                return server_error(error);
            }
            user
        }
        Ok(None) => {
            if let Some(reason) = restrictions::sign_up_refusal(&app.settings, &email) {
                return retry(reason);
            }
            match create_user(&state, &app, &email, true, None, None, None).await {
                Ok(user) => {
                    audit::log(
                        &state.db,
                        &app.id,
                        Some(&user.id),
                        "user.created",
                        &client,
                        json!({ "method": "email_code" }),
                    )
                    .await;
                    user
                }
                Err(error) => return server_error(error),
            }
        }
        Err(error) => return server_error(error.into()),
    };
    finish_sign_in(&state, &app, jar, &client, &user, "email_code", &return_to).await
}

/// Someone just proved they own an address whose account was never verified.
/// Whatever was set up before that proof (a password, sessions) may belong to
/// someone else who typed the address, so it goes.
async fn claim_unverified(state: &State, app: &App, user_id: &str) -> anyhow::Result<()> {
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM identities WHERE app_id = $1 AND user_id = $2 AND kind = 'password'")
        .bind(&app.id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    users::mark_verified(&mut tx, &app.id, user_id).await?;
    tx.commit().await?;
    sessions::revoke_all(&state.db, &app.id, user_id, None).await?;
    Ok(())
}

async fn mark_verified(state: &State, app: &App, user_id: &str) -> anyhow::Result<()> {
    let mut tx = state.db.begin().await?;
    users::mark_verified(&mut tx, &app.id, user_id).await?;
    tx.commit().await?;
    Ok(())
}

async fn create_user(
    state: &State,
    app: &App,
    email: &str,
    verified: bool,
    name: Option<&str>,
    image_url: Option<&str>,
    password_hash: Option<&str>,
) -> anyhow::Result<User> {
    let mut tx = state.db.begin().await?;
    let user = users::create(&mut tx, &app.id, email, verified, name, image_url).await?;
    if let Some(hash) = password_hash {
        users::set_password(&mut tx, &app.id, &user.id, hash).await?;
    }
    tx.commit().await?;
    Ok(user)
}

// ---------------------------------------------------------------- sign up

fn render_sign_up(
    app: &App,
    csrf: &str,
    return_to: &str,
    email: &str,
    name: &str,
    error: Option<&str>,
) -> Html<String> {
    views::sign_up(
        &Ctx {
            app,
            csrf,
            return_to,
        },
        email,
        name,
        error,
    )
}

async fn sign_up_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<PageParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let (jar, token) = csrf(&state, jar);
    with_jar(
        jar,
        render_sign_up(
            &app,
            &token,
            &return_to,
            params.email.as_deref().unwrap_or(""),
            "",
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
    let name = form
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| n.chars().take(100).collect::<String>());
    let again = |jar: CookieJar, message: &str| {
        with_jar(
            jar,
            render_sign_up(
                &app,
                &token,
                &return_to,
                &form.email,
                name.as_deref().unwrap_or(""),
                Some(message),
            ),
        )
    };
    if !app.settings.methods.password {
        return again(jar, "Sign up with an email code instead.");
    }
    let Some(email) = normalize_email(&form.email) else {
        return again(jar, "Enter a valid email address.");
    };
    if limited(
        &state,
        format!("signup:ip:{}", client.key()),
        10,
        TEN_MINUTES,
    ) {
        return again(
            jar,
            "Too many sign-ups from this network. Wait a few minutes and try again.",
        );
    }
    if let Some(reason) = restrictions::sign_up_refusal(&app.settings, &email) {
        return again(jar, reason);
    }
    if let Some(reason) = restrictions::password_refusal(
        &app.settings,
        &state.http,
        state.config.leaked_password_check,
        &state.config.leaked_password_url,
        &form.password,
    )
    .await
    {
        return again(jar, &reason);
    }
    let verify_next = Redirect::to(&format!(
        "/verify-email?email={}&return_to={}",
        q(&email),
        q(&return_to)
    ))
    .into_response();
    let existing = match users::by_email(&state.db, &app.id, &email).await {
        Ok(existing) => existing,
        Err(error) => return server_error(error.into()),
    };
    let hash = match crypto::hash_password(form.password.clone()).await {
        Ok(hash) => hash,
        Err(error) => return server_error(error),
    };
    match existing {
        Some(user) if user.email_verified => {
            // Tell the owner by email; the page looks the same as a new sign-up.
            let notice = email::already_registered(app.display_name());
            if let Err(error) = state
                .mailer
                .send(&email, &notice.subject, &notice.text, &notice.html)
                .await
            {
                return server_error(error);
            }
            if app.settings.require_email_verification {
                return verify_next;
            }
            again(
                jar,
                "An account with this email already exists. Sign in instead.",
            )
        }
        Some(user) => {
            // Never verified: whoever proves the address now owns the account.
            let result = async {
                let mut tx = state.db.begin().await?;
                users::set_password(&mut tx, &app.id, &user.id, &hash).await?;
                tx.commit().await?;
                send_code(&state, &app, Purpose::VerifyEmail, &email).await
            }
            .await;
            match result {
                Ok(()) => verify_next,
                Err(error) => server_error(error),
            }
        }
        None => {
            // A password sign-up proves nothing about the address until a code is entered.
            let user = match create_user(
                &state,
                &app,
                &email,
                false,
                name.as_deref(),
                None,
                Some(&hash),
            )
            .await
            {
                Ok(user) => user,
                Err(error) => return server_error(error),
            };
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "user.created",
                &client,
                json!({ "method": "password" }),
            )
            .await;
            if app.settings.require_email_verification {
                if let Err(error) = send_code(&state, &app, Purpose::VerifyEmail, &email).await {
                    return server_error(error);
                }
                return verify_next;
            }
            finish_sign_in(&state, &app, jar, &client, &user, "password", &return_to).await
        }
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
    if limited(&state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return retry("Too many attempts. Wait a minute and try again.");
    }
    let result = match verify::check(
        &state.db,
        &state.config.code_secret,
        &app.id,
        Purpose::VerifyEmail,
        &email,
        &form.code,
    )
    .await
    {
        Ok(result) => result,
        Err(error) => return server_error(error.into()),
    };
    if !matches!(result, Checked::Ok(_)) {
        return retry(code_message(&result));
    }
    let user = match users::by_email(&state.db, &app.id, &email).await {
        Ok(Some(user)) if !user.banned => user,
        Ok(_) => return retry("This account can't sign in."),
        Err(error) => return server_error(error.into()),
    };
    if let Err(error) = mark_verified(&state, &app, &user.id).await {
        return server_error(error);
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "email.verified",
        &client,
        json!({}),
    )
    .await;
    finish_sign_in(
        &state,
        &app,
        jar,
        &client,
        &user,
        "email_verification",
        &return_to,
    )
    .await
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
    if !limited(&state, format!("code:{}:{email}", app.id), 5, TEN_MINUTES)
        && !limited(&state, format!("code:ip:{}", client.key()), 20, TEN_MINUTES)
        && let Ok(Some(user)) = users::by_email(&state.db, &app.id, &email).await
        && !user.email_verified
        && !user.banned
        && let Err(error) = send_code(&state, &app, Purpose::VerifyEmail, &email).await
    {
        return server_error(error);
    }
    Redirect::to(&format!(
        "/verify-email?email={}&return_to={}&notice={}",
        q(&email),
        q(&return_to),
        q("If a code was due, a new one is on its way.")
    ))
    .into_response()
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
    if !limited(&state, format!("code:{}:{email}", app.id), 5, TEN_MINUTES)
        && !limited(&state, format!("code:ip:{}", client.key()), 20, TEN_MINUTES)
        && let Ok(Some(user)) = users::by_email(&state.db, &app.id, &email).await
        && !user.banned
        && let Err(error) = send_code(&state, &app, Purpose::ResetPassword, &email).await
    {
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
    if limited(&state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return again(jar, "Too many attempts. Wait a minute and try again.");
    }
    // Check the password first, so a refused password does not use up the code.
    if let Some(reason) = restrictions::password_refusal(
        &app.settings,
        &state.http,
        state.config.leaked_password_check,
        &state.config.leaked_password_url,
        &form.password,
    )
    .await
    {
        return again(jar, &reason);
    }
    let result = match verify::check(
        &state.db,
        &state.config.code_secret,
        &app.id,
        Purpose::ResetPassword,
        &email,
        &form.code,
    )
    .await
    {
        Ok(result) => result,
        Err(error) => return server_error(error.into()),
    };
    if !matches!(result, Checked::Ok(_)) {
        return again(jar, code_message(&result));
    }
    let user = match users::by_email(&state.db, &app.id, &email).await {
        Ok(Some(user)) if !user.banned => user,
        Ok(_) => return again(jar, "This account can't sign in."),
        Err(error) => return server_error(error.into()),
    };
    let outcome = async {
        let hash = crypto::hash_password(form.password.clone()).await?;
        let mut tx = state.db.begin().await?;
        users::set_password(&mut tx, &app.id, &user.id, &hash).await?;
        users::mark_verified(&mut tx, &app.id, &user.id).await?;
        tx.commit().await?;
        sessions::revoke_all(&state.db, &app.id, &user.id, None).await?;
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
        "password.reset",
        &client,
        json!({}),
    )
    .await;
    finish_sign_in(
        &state,
        &app,
        jar,
        &client,
        &user,
        "password_reset",
        &return_to,
    )
    .await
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
    let credentials = match providers::credentials(&state, &app, provider).await {
        Ok(Some(credentials)) => credentials,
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
    let redirect_uri = format!(
        "{}/oauth/{}/callback",
        state.config.app_origin(&app.slug),
        provider.as_str()
    );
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
            &credentials,
            &redirect_uri,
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
    if params.error.is_some() {
        return fail(&format!("{} sign-in was cancelled.", provider.label()));
    }
    let Some(code) = params.code.as_deref() else {
        return fail("Sign-in was interrupted. Try again.");
    };
    let credentials = match providers::credentials(&state, &app, provider).await {
        Ok(Some(credentials)) => credentials,
        Ok(None) => return fail("This sign-in method is not set up."),
        Err(error) => return server_error(error),
    };
    let redirect_uri = format!(
        "{}/oauth/{}/callback",
        state.config.app_origin(&app.slug),
        provider.as_str()
    );
    let profile = match providers::profile(
        &state,
        provider,
        &credentials,
        code,
        &redirect_uri,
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

    let user =
        match users::by_provider(&state.db, &app.id, provider.as_str(), &profile.subject).await {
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
                        if let Some(reason) = restrictions::sign_up_refusal(&app.settings, &email) {
                            return fail(reason);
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

async fn require_session(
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
    let page = views::account(
        &app,
        &token,
        views::AccountView {
            user: &user,
            identities: &identities,
            sessions: &sessions,
            current_session: &session.id,
            error: params.error.as_deref(),
            notice: params.notice.as_deref(),
        },
    );
    with_jar(jar, page)
}

fn to_account(error: Option<&str>, notice: Option<&str>) -> Response {
    let mut url = "/account".to_string();
    if let Some(error) = error {
        url.push_str(&format!("?error={}", q(error)));
    } else if let Some(notice) = notice {
        url.push_str(&format!("?notice={}", q(notice)));
    }
    Redirect::to(&url).into_response()
}

#[derive(Deserialize)]
struct CsrfForm {
    csrf: String,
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
    let name = form
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| n.chars().take(100).collect::<String>());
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
    match users::unlink(
        &state.db,
        &app.id,
        &user.id,
        &id,
        app.settings.methods.email_code,
    )
    .await
    {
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
