//! The second step of signing in, and turning it on and off.

use axum::extract::{Query, State as AxState};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Router};
use axum_extra::extract::CookieJar;
use axum_extra::extract::cookie::{Cookie, SameSite};
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;

use super::hosted::{
    SignedIn, csrf, csrf_failed, csrf_ok, limited, open_session, prove, require_session,
    safe_return, server_error, sign_in_again, tell, to_account, with_jar,
};
use crate::apps::{App, TwoFactor};
use crate::html::q;
use crate::ratelimit::{MINUTE, TEN_MINUTES};
use crate::second_factor::{self, Checked};
use crate::users::{self, User};
use crate::views::{self, Ctx};
use crate::{Client, HostApp, State, audit, crypto, sessions};

/// Holds the half-finished sign-in between its two steps.
const STEP_COOKIE: &str = "__mv_step";

pub fn router() -> Router<State> {
    Router::new()
        .route("/sign-in/two-factor", get(ask_page).post(answer))
        .route("/account/two-factor", get(set_up_page).post(set_up))
        .route("/account/two-factor/confirm", post(confirm))
        .route("/account/two-factor/codes", post(new_codes))
        .route("/account/two-factor/off", post(turn_off))
}

fn step_cookie(state: &State, token: String, age: time::Duration) -> Cookie<'static> {
    Cookie::build((STEP_COOKIE, token))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Lax)
        .path("/sign-in")
        .max_age(age)
        .build()
}

// ---------------------------------------------------------------- signing in

/// The first factor was right. No session yet: keep where they were going and
/// ask for the second.
pub async fn ask(
    state: &State,
    app: &App,
    jar: CookieJar,
    user: &User,
    method: &str,
    return_to: &str,
) -> Response {
    let token = crypto::random_token(32);
    let saved = sqlx::query(
        "INSERT INTO pending_sign_ins (token_hash, app_id, user_id, method, return_to, expires_at) \
         VALUES ($1, $2, $3, $4, $5, now() + interval '10 minutes')",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .bind(&user.id)
    .bind(method)
    .bind(return_to)
    .execute(&state.db)
    .await;
    if let Err(error) = saved {
        return server_error(error.into());
    }
    let cookie = step_cookie(state, token, time::Duration::minutes(10));
    (jar.add(cookie), Redirect::to("/sign-in/two-factor")).into_response()
}

#[derive(sqlx::FromRow)]
struct Pending {
    user_id: String,
    method: String,
    return_to: String,
}

async fn pending(state: &State, app: &App, jar: &CookieJar) -> sqlx::Result<Option<Pending>> {
    let Some(cookie) = jar.get(STEP_COOKIE) else {
        return Ok(None);
    };
    sqlx::query_as(
        "SELECT user_id, method, return_to FROM pending_sign_ins \
         WHERE token_hash = $1 AND app_id = $2 AND expires_at > now()",
    )
    .bind(crypto::sha256(cookie.value().as_bytes()))
    .bind(&app.id)
    .fetch_optional(&state.db)
    .await
}

fn start_over() -> Response {
    Redirect::to(&format!(
        "/sign-in?error={}",
        q("Sign-in took too long. Start again.")
    ))
    .into_response()
}

#[derive(Deserialize)]
struct AskParams {
    backup: Option<String>,
    error: Option<String>,
}

async fn ask_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<AskParams>,
) -> Response {
    let pending = match pending(&state, &app, &jar).await {
        Ok(Some(pending)) => pending,
        Ok(None) => return start_over(),
        Err(error) => return server_error(error.into()),
    };
    let (jar, csrf) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &csrf,
        return_to: &pending.return_to,
    };
    let page = views::second_step(&ctx, params.backup.is_some(), params.error.as_deref());
    with_jar(jar, page)
}

#[derive(Deserialize)]
struct AnswerForm {
    csrf: String,
    code: String,
    backup: Option<String>,
}

async fn answer(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<AnswerForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let backup = form.backup.is_some();
    let retry = |message: &str| {
        Redirect::to(&format!(
            "/sign-in/two-factor?{}error={}",
            if backup { "backup=1&" } else { "" },
            q(message)
        ))
        .into_response()
    };
    if limited(&state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return retry("Too many attempts. Wait a minute and try again.");
    }
    let pending = match pending(&state, &app, &jar).await {
        Ok(Some(pending)) => pending,
        Ok(None) => return start_over(),
        Err(error) => return server_error(error.into()),
    };
    let checked =
        match second_factor::check(&state, &app.id, &pending.user_id, &form.code, backup).await {
            Ok(checked) => checked,
            Err(error) => return server_error(error),
        };
    let second = match checked {
        Checked::App => "authenticator",
        Checked::Backup => "backup_code",
        Checked::Wrong | Checked::Locked => {
            audit::log(
                &state.db,
                &app.id,
                Some(&pending.user_id),
                "sign_in.failed",
                &client,
                json!({ "method": "two_factor" }),
            )
            .await;
            return retry(match checked {
                Checked::Locked => "Too many wrong codes. Wait 15 minutes and try again.",
                _ if backup => "That backup code is incorrect or already used.",
                _ => "That code is incorrect. Use the newest one in your app.",
            });
        }
    };
    // Spend the half-finished sign-in, so it makes one session at most.
    let spent = sqlx::query("DELETE FROM pending_sign_ins WHERE token_hash = $1")
        .bind(crypto::sha256(
            jar.get(STEP_COOKIE)
                .map(Cookie::value)
                .unwrap_or_default()
                .as_bytes(),
        ))
        .execute(&state.db)
        .await;
    match spent {
        Ok(done) if done.rows_affected() == 1 => {}
        Ok(_) => return start_over(),
        Err(error) => return server_error(error.into()),
    }
    let user = match users::by_id(&state.db, &app.id, &pending.user_id).await {
        Ok(Some(user)) if !user.banned => user,
        Ok(_) => return start_over(),
        Err(error) => return server_error(error.into()),
    };
    let jar = jar.add(step_cookie(&state, String::new(), time::Duration::ZERO));
    let signed_in = SignedIn {
        user: &user,
        method: &pending.method,
        second: Some(second),
        two_factor: true,
    };
    match open_session(&state, &app, jar, &client, signed_in).await {
        Ok(jar) => {
            if backup {
                tell(
                    &state,
                    &app,
                    &user,
                    "Backup code used",
                    "Someone signed in with a backup code",
                )
                .await;
            }
            (jar, Redirect::to(&pending.return_to)).into_response()
        }
        Err(error) => server_error(error.into()),
    }
}

// ------------------------------------------------------------ the account page

#[derive(Deserialize)]
struct SetUpParams {
    return_to: Option<String>,
    error: Option<String>,
}

fn set_up_url(return_to: &str, error: Option<&str>) -> String {
    let mut url = format!("/account/two-factor?return_to={}", q(return_to));
    if let Some(error) = error {
        url.push_str(&format!("&error={}", q(error)));
    }
    url
}

/// Back through sign-in, then to setting up.
fn sign_in_to_set_up(return_to: &str) -> Response {
    Redirect::to(&format!(
        "/sign-in?fresh=1&return_to={}&notice={}",
        q(&set_up_url(return_to, None)),
        q("Sign in again to set up two-factor.")
    ))
    .into_response()
}

async fn set_up_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<SetUpParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    if app.settings.two_factor == TwoFactor::Off {
        return to_account(Some("This app doesn't use two-factor."), None);
    }
    match second_factor::status(&state.db, &app.id, &user.id).await {
        // On already, but not asked for in this session: sign in with it.
        Ok(Some(_)) if !session.two_factor => return sign_in_to_set_up(&return_to),
        Ok(Some(_)) => return Redirect::to(&return_to).into_response(),
        Ok(None) => {}
        Err(error) => return server_error(error.into()),
    }
    // The page shows the secret, so only to someone who just signed in, or
    // gave their password to get here.
    if !session.is_recent() && !allowed(&state, &jar, &session.id) {
        return sign_in_to_set_up(&return_to);
    }
    let secret = match second_factor::begin(&state, &app.id, &user.id).await {
        Ok(Some(secret)) => secret,
        Ok(None) => return to_account(None, None),
        Err(error) => return server_error(error),
    };
    let account = user.email.as_deref().unwrap_or(&user.id);
    let url = second_factor::otpauth_url(app.display_name(), account, &secret);
    let (jar, csrf) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &csrf,
        return_to: &return_to,
    };
    let page = views::two_factor_set_up(
        &ctx,
        &url,
        &second_factor::base32(&secret),
        params.error.as_deref(),
    );
    with_jar(jar, page)
}

/// Says the password was just given, for the page that shows the secret.
/// Signed, so holding a stolen session isn't enough to make one.
const ALLOW_COOKIE: &str = "__mv_2fa";

fn allowance(state: &State, session_id: &str, until: i64) -> String {
    let signature = crypto::keyed_hash(
        &state.config.code_secret,
        &["two_factor_set_up", session_id, &until.to_string()],
    );
    format!("{until}.{}", crypto::sha256_b64(&signature))
}

fn allowed(state: &State, jar: &CookieJar, session_id: &str) -> bool {
    let Some(value) = jar.get(ALLOW_COOKIE).map(Cookie::value) else {
        return false;
    };
    let until = value.split('.').next().and_then(|until| until.parse().ok());
    until.is_some_and(|until| {
        until > Utc::now().timestamp()
            && crypto::equal(
                value.as_bytes(),
                allowance(state, session_id, until).as_bytes(),
            )
    })
}

#[derive(Deserialize)]
struct ProofForm {
    csrf: String,
    current_password: Option<String>,
}

/// From the account page: prove it's you, then set up.
async fn set_up(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Form(form): Form<ProofForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let password = form.current_password.as_deref();
    let notice = "Sign in again to set up two-factor.";
    if let Err(response) = prove(&state, &app, &session, &user, password, notice).await {
        return response;
    }
    let until = Utc::now().timestamp() + 600;
    let cookie = Cookie::build((ALLOW_COOKIE, allowance(&state, &session.id, until)))
        .http_only(true)
        .secure(state.config.cookie_secure)
        .same_site(SameSite::Strict)
        .path("/account/two-factor")
        .max_age(time::Duration::minutes(10))
        .build();
    (jar.add(cookie), Redirect::to("/account/two-factor")).into_response()
}

#[derive(Deserialize)]
struct ConfirmForm {
    csrf: String,
    return_to: Option<String>,
    code: String,
}

async fn confirm(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ConfirmForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let again =
        |message: &str| Redirect::to(&set_up_url(&return_to, Some(message))).into_response();
    if app.settings.two_factor == TwoFactor::Off {
        return to_account(Some("This app doesn't use two-factor."), None);
    }
    if limited(&state, format!("2fa:{}", user.id), 10, TEN_MINUTES) {
        return again("Too many attempts. Wait a few minutes and try again.");
    }
    let codes = match second_factor::confirm(&state, &app.id, &user.id, &form.code).await {
        Ok(Some(codes)) => codes,
        Ok(None) => {
            return again("That code is incorrect. Use the newest one in your app.");
        }
        Err(error) => return server_error(error),
    };
    // Sessions from before never passed a second factor, so they end.
    let outcome = async {
        sessions::mark_two_factor(&state.db, &app.id, &session.id).await?;
        sessions::revoke_all(&state.db, &app.id, &user.id, Some(&session.id)).await
    }
    .await;
    if let Err(error) = outcome {
        return server_error(error.into());
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "two_factor.on",
        &client,
        json!({}),
    )
    .await;
    tell(
        &state,
        &app,
        &user,
        "Two-factor is on",
        "Two-factor was turned on",
    )
    .await;
    show_codes(&state, &app, jar, &codes, &return_to, true)
}

fn show_codes(
    state: &State,
    app: &App,
    jar: CookieJar,
    codes: &[String],
    return_to: &str,
    first: bool,
) -> Response {
    let (jar, csrf) = csrf(state, jar);
    let ctx = Ctx {
        app,
        csrf: &csrf,
        return_to,
    };
    with_jar(jar, views::backup_codes(&ctx, codes, first))
}

async fn new_codes(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ProofForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let password = form.current_password.as_deref();
    let notice = "Sign in again to get new backup codes.";
    if let Err(response) = prove(&state, &app, &session, &user, password, notice).await {
        return response;
    }
    let codes = match second_factor::new_backup_codes(&state, &app.id, &user.id).await {
        Ok(Some(codes)) => codes,
        Ok(None) => return to_account(Some("Two-factor isn't on."), None),
        Err(error) => return server_error(error),
    };
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "two_factor.new_codes",
        &client,
        json!({}),
    )
    .await;
    show_codes(&state, &app, jar, &codes, "/account", false)
}

async fn turn_off(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ProofForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    if app.settings.two_factor == TwoFactor::Required {
        return to_account(Some("This app requires two-factor."), None);
    }
    // A session from before two-factor, or a password alone, isn't enough to
    // take it away.
    if !session.two_factor {
        return sign_in_again("Sign in again to turn off two-factor.");
    }
    let password = form.current_password.as_deref();
    let notice = "Sign in again to turn off two-factor.";
    if let Err(response) = prove(&state, &app, &session, &user, password, notice).await {
        return response;
    }
    let outcome = async {
        let mut tx = state.db.begin().await?;
        let was_on = second_factor::turn_off(&mut tx, &app.id, &user.id).await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(was_on)
    }
    .await;
    match outcome {
        Ok(true) => {}
        Ok(false) => return to_account(None, None),
        Err(error) => return server_error(error.into()),
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "two_factor.off",
        &client,
        json!({}),
    )
    .await;
    tell(
        &state,
        &app,
        &user,
        "Two-factor is off",
        "Two-factor was turned off",
    )
    .await;
    to_account(None, Some("Two-factor is off."))
}
