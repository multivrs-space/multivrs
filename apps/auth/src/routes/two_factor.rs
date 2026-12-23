//! The second step of signing in, and turning it on and off.

use axum::extract::{Query, State as AxState};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Router};
use axum_extra::extract::CookieJar;
use axum_extra::extract::cookie::{Cookie, SameSite};
use chrono::Utc;
use serde::Deserialize;

use super::account::{require_session, say_no, sender, sent_by, to_account};
use super::hosted::{
    csrf, csrf_failed, csrf_ok, open_session, safe_return, server_error, with_jar,
};
use crate::account::{Person, Refused, tell_backup_used};
use crate::apps::{App, TwoFactor};
use crate::html::q;
use crate::second_factor;
use crate::steps::{self, Held, SecondStep, SignedIn, Stage};
use crate::users::User;
use crate::views::{self, Ctx};
use crate::{Client, HostApp, State, crypto};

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
    let held = Held {
        user_id: user.id.clone(),
        method: method.into(),
        return_to: return_to.into(),
        second: None,
        ..Default::default()
    };
    let token = match steps::hold(state, app, Stage::Second, &held, 10).await {
        Ok(token) => token,
        Err(error) => return server_error(error.into()),
    };
    let cookie = step_cookie(state, token, time::Duration::minutes(10));
    (jar.add(cookie), Redirect::to("/sign-in/two-factor")).into_response()
}

async fn pending(state: &State, app: &App, jar: &CookieJar) -> sqlx::Result<Option<Held>> {
    match jar.get(STEP_COOKIE) {
        Some(cookie) => steps::held(state, app, Stage::Second, cookie.value()).await,
        None => Ok(None),
    }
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
    let token = jar.get(STEP_COOKIE).map(Cookie::value).unwrap_or_default();
    let (user, pending, second) =
        match steps::second_step(&state, &app, &client, token, &form.code, backup).await {
            Ok(SecondStep::Passed { user, held, second }) => (user, held, second),
            Ok(SecondStep::Refused(message)) => return retry(message),
            Ok(SecondStep::Expired) => return start_over(),
            Err(error) => return server_error(error),
        };
    let jar = jar.add(step_cookie(&state, String::new(), time::Duration::ZERO));
    let signed_in = SignedIn {
        user: &user,
        method: &pending.method,
        second: Some(second),
        two_factor: true,
        acting: None,
    };
    match open_session(&state, &app, jar, &client, signed_in).await {
        Ok(jar) => {
            if backup {
                tell_backup_used(&state, &app, &user).await;
            }
            (jar, Redirect::to(&pending.return_to)).into_response()
        }
        Err(error) => server_error(error),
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
    let person = Person {
        state: &state,
        app: &app,
        client: &client,
        session: &session,
        user: &user,
    };
    let again = "Sign in again to set up two-factor.";
    if let Err(refused) = person.prove(password, again).await {
        return say_no(refused);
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
    sent_by!(person = state, app, client, jar, &form.csrf);
    let return_to = safe_return(form.return_to.as_deref());
    match person.confirm_two_factor(&form.code).await {
        Ok(codes) => show_codes(&state, &app, jar, &codes, &return_to, true),
        Err(Refused::Because(_)) if app.settings.two_factor == TwoFactor::Off => {
            to_account(Some("This app doesn't use two-factor."), None)
        }
        Err(Refused::Because(reason)) => {
            Redirect::to(&set_up_url(&return_to, Some(&reason))).into_response()
        }
        Err(refused) => say_no(refused),
    }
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
    sent_by!(person = state, app, client, jar, &form.csrf);
    let made = person.new_backup_codes(form.current_password.as_deref());
    match made.await {
        Ok(codes) => show_codes(&state, &app, jar, &codes, "/account", false),
        Err(refused) => say_no(refused),
    }
}

async fn turn_off(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ProofForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    let done = person.two_factor_off(form.current_password.as_deref());
    match done.await {
        Ok(()) => to_account(None, Some("Two-factor is off.")),
        Err(refused) => say_no(refused),
    }
}
