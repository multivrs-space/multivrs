//! The hosted account page and its forms.

use axum::extract::{Form, Path, Query, State as AxState};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum_extra::extract::CookieJar;
use serde::Deserialize;

use super::hosted::{
    PageParams, SESSION_COOKIE, csrf, csrf_failed, csrf_ok, current_session, removal, render_code,
    server_error, tidy_name, with_jar,
};
use crate::account::{Person, Refused};
use crate::apps::App;
use crate::html::q;
use crate::sessions::{self, Session};
use crate::users::{self, User, WayIn, normalize_email};
use crate::views::{self, CodeFor};
use crate::{Client, HostApp, State, passkeys, second_factor};

pub fn router() -> axum::Router<State> {
    axum::Router::new()
        .route("/account", get(page))
        .route("/account/profile", post(profile))
        .route("/account/username", post(username))
        .route("/account/password", post(password))
        .route("/account/email", get(email_page).post(email))
        .route("/account/email/verify", post(email_verify))
        .route("/account/email/resend", post(email_resend))
        .route("/account/identities/{id}/unlink", post(unlink))
        .route("/account/sessions/{id}/revoke", post(end_session))
        .route("/account/sessions/revoke-others", post(end_others))
        .route("/account/delete", post(delete))
}

pub(super) async fn require_session(
    state: &State,
    app: &App,
    jar: &CookieJar,
) -> Result<(Session, User), Response> {
    let to = |page: &str| Redirect::to(&format!("{page}?return_to=/account")).into_response();
    match current_session(state, app, jar).await {
        // A guest has nothing to change yet but having no account.
        Ok(Some((_, user))) if user.guest => Err(to("/sign-up")),
        Ok(Some((session, user))) if session.actor.is_none() && app.needs_terms(&user) => {
            Err(to("/account/terms"))
        }
        Ok(Some(found)) => Ok(found),
        Ok(None) => Err(to("/sign-in")),
        Err(error) => Err(server_error(error)),
    }
}

/// Whose form this is, once it's known to have come from our own page.
pub(super) async fn sender(
    state: &State,
    app: &App,
    jar: &CookieJar,
    csrf: &str,
) -> Result<(Session, User), Response> {
    if !csrf_ok(jar, csrf) {
        return Err(csrf_failed());
    }
    let found = require_session(state, app, jar).await?;
    if found.0.actor.is_some() {
        return Err(to_account(Some(crate::account::NOT_THEM), None));
    }
    Ok(found)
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

pub(super) fn say_no(refused: Refused) -> Response {
    match refused {
        Refused::Because(reason) => to_account(Some(&reason), None),
        Refused::SignInAgain(notice) => sign_in_again(notice),
        Refused::Failed(error) => server_error(error),
    }
}

fn answer(done: Result<(), Refused>, notice: &str) -> Response {
    match done {
        Ok(()) => to_account(None, Some(notice)),
        Err(refused) => say_no(refused),
    }
}

async fn page(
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
    let (db, app_id, user_id) = (&state.db, &app.id, &user.id);
    let found = async {
        anyhow::Ok((
            users::identities(db, app_id, user_id).await?,
            sessions::list_for_user(db, app_id, user_id).await?,
            passkeys::list(db, app_id, user_id).await?,
            second_factor::status(db, app_id, user_id).await?,
        ))
    };
    let (identities, sessions, passkeys, two_factor) = match found.await {
        Ok(found) => found,
        Err(error) => return server_error(error),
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

#[derive(Deserialize)]
pub(super) struct CsrfForm {
    pub csrf: String,
}

/// Each form's handler: who sent it, then what to do for them.
macro_rules! sent_by {
    ($person:ident = $state:ident, $app:ident, $client:ident, $jar:ident, $csrf:expr) => {
        let (session, user) = match sender(&$state, &$app, &$jar, $csrf).await {
            Ok(found) => found,
            Err(response) => return response,
        };
        let $person = Person {
            state: &$state,
            app: &$app,
            client: &$client,
            session: &session,
            user: &user,
        };
    };
}
pub(super) use sent_by;

#[derive(Deserialize)]
struct ProfileForm {
    csrf: String,
    name: Option<String>,
    image_url: Option<String>,
}

async fn profile(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ProfileForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    let name = tidy_name(form.name.as_deref());
    let done = person.set_profile(name.as_deref(), form.image_url.as_deref());
    answer(done.await, "Profile saved.")
}

#[derive(Deserialize)]
struct UsernameForm {
    csrf: String,
    username: String,
}

async fn username(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<UsernameForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    answer(person.set_username(&form.username).await, "Username saved.")
}

#[derive(Deserialize)]
struct PasswordForm {
    csrf: String,
    current_password: Option<String>,
    new_password: String,
}

async fn password(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<PasswordForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    let done = person.set_password(form.current_password.as_deref(), &form.new_password);
    answer(done.await, "Password saved. Other devices were signed out.")
}

// ---------------------------------------------------------------- email

fn to_change_email(email: &str, error: Option<&str>, notice: Option<&str>) -> Response {
    let mut url = format!("/account/email?email={}", q(email));
    if let Some(error) = error {
        url.push_str(&format!("&error={}", q(error)));
    } else if let Some(notice) = notice {
        url.push_str(&format!("&notice={}", q(notice)));
    }
    Redirect::to(&url).into_response()
}

#[derive(Deserialize)]
struct ChangeEmailForm {
    csrf: String,
    email: String,
    current_password: Option<String>,
}

async fn email(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<ChangeEmailForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    let asked = person.ask_email(&form.email, form.current_password.as_deref());
    match asked.await {
        Ok(email) => to_change_email(&email, None, None),
        Err(refused) => say_no(refused),
    }
}

async fn email_page(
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
    let page = render_code(
        &app,
        &token,
        CodeFor::ChangeEmail,
        &email,
        "/account",
        params.error.as_deref(),
        params.notice.as_deref(),
    );
    with_jar(jar, page)
}

#[derive(Deserialize)]
struct CodeForm {
    csrf: String,
    email: String,
    code: String,
}

async fn email_verify(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<CodeForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    let Some(email) = normalize_email(&form.email) else {
        return to_account(None, None);
    };
    match person.confirm_email(&email, &form.code).await {
        Err(Refused::Because(reason)) => to_change_email(&email, Some(&reason), None),
        done => answer(done, "Email changed. Other devices were signed out."),
    }
}

#[derive(Deserialize)]
struct EmailForm {
    csrf: String,
    email: String,
}

async fn email_resend(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<EmailForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    let Some(email) = normalize_email(&form.email) else {
        return to_account(None, None);
    };
    match person.resend_email(&email).await {
        Ok(true) => to_change_email(&email, None, Some("A new code is on its way.")),
        Ok(false) => to_account(Some("Start the email change again."), None),
        Err(Refused::Because(reason)) => to_change_email(&email, Some(&reason), None),
        Err(refused) => say_no(refused),
    }
}

// ---------------------------------------------------------------- ways in, devices

async fn unlink(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Path(id): Path<String>,
    Form(form): Form<CsrfForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    answer(
        person.remove_way_in(WayIn::Identity, &id).await,
        "Unlinked.",
    )
}

async fn end_session(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Path(id): Path<String>,
    Form(form): Form<CsrfForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    answer(person.end_session(&id).await, "That device was signed out.")
}

async fn end_others(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<CsrfForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    answer(
        person.end_other_sessions().await,
        "Other devices were signed out.",
    )
}

#[derive(Deserialize)]
struct DeleteForm {
    csrf: String,
    confirm: String,
}

async fn delete(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<DeleteForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    if let Err(refused) = person.delete(&form.confirm).await {
        return say_no(refused);
    }
    let to = Redirect::to("/sign-in?notice=Your%20account%20was%20deleted.");
    (jar.add(removal(SESSION_COOKIE)), to).into_response()
}
