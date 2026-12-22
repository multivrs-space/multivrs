//! Passkeys: the page script asks for a challenge, the browser asks the
//! person, and the answer comes back here.

use axum::extract::{Path, State as AxState};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Form, Json, Router};
use axum_extra::extract::CookieJar;
use serde::Deserialize;
use serde_json::json;

use super::account::{CsrfForm, require_session, say_no, sender, sent_by, to_account};
use super::hosted::{csrf_ok, open_session, safe_return, server_error};
use crate::account::{Person, Refused};
use crate::apps::App;
use crate::passkeys::{Answer, NewCredential, Site};
use crate::steps::{self, Context, SignedIn};
use crate::users::WayIn;
use crate::{Client, HostApp, State};

pub fn router() -> Router<State> {
    Router::new()
        .route("/passkeys/sign-in/start", post(start_sign_in))
        .route("/passkeys/sign-in/finish", post(finish_sign_in))
        .route("/account/passkeys/start", post(start_adding))
        .route("/account/passkeys/finish", post(finish_adding))
        .route("/account/passkeys/{id}/remove", post(remove))
}

/// A refusal for the page script to show.
fn refuse(message: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message }))).into_response()
}

const EXPIRED: &str = "This page expired. Reload it and try again.";

fn context<'a>(state: &'a State, app: &'a App, client: &'a Client) -> Context<'a> {
    Context {
        state,
        app,
        client,
        browser: "",
        return_to: "/",
        in_app: false,
    }
}

#[derive(Deserialize)]
struct Start {
    csrf: String,
}

async fn start_sign_in(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Json(body): Json<Start>,
) -> Response {
    if !csrf_ok(&jar, &body.csrf) {
        return refuse(EXPIRED);
    }
    let site = match Site::live(&state, &app) {
        Ok(site) => site,
        Err(error) => return server_error(error),
    };
    match steps::ask_passkey(context(&state, &app, &client), &site).await {
        Ok(Ok(started)) => Json(started).into_response(),
        Ok(Err(message)) => refuse(message),
        Err(error) => server_error(error),
    }
}

#[derive(Deserialize)]
struct FinishSignIn {
    csrf: String,
    token: String,
    return_to: Option<String>,
    credential: Answer,
}

async fn finish_sign_in(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Json(body): Json<FinishSignIn>,
) -> Response {
    if !csrf_ok(&jar, &body.csrf) {
        return refuse(EXPIRED);
    }
    let site = match Site::live(&state, &app) {
        Ok(site) => site,
        Err(error) => return server_error(error),
    };
    let cx = context(&state, &app, &client);
    let user = match steps::check_passkey(cx, &site, &body.token, &body.credential).await {
        Ok(Ok(user)) => user,
        Ok(Err(message)) => return refuse(message),
        Err(error) => return server_error(error),
    };
    match open_session(&state, &app, jar, &client, SignedIn::by_passkey(&user)).await {
        Ok(jar) => {
            let redirect = safe_return(body.return_to.as_deref());
            (jar, Json(json!({ "redirect": redirect }))).into_response()
        }
        Err(error) => server_error(error),
    }
}

#[derive(Deserialize)]
struct StartAdding {
    csrf: String,
    current_password: Option<String>,
}

async fn start_adding(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Json(body): Json<StartAdding>,
) -> Response {
    if !csrf_ok(&jar, &body.csrf) {
        return refuse(EXPIRED);
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return redirected(response),
    };
    let site = match Site::live(&state, &app) {
        Ok(site) => site,
        Err(error) => return server_error(error),
    };
    let person = Person {
        state: &state,
        app: &app,
        client: &client,
        session: &session,
        user: &user,
    };
    match person
        .start_passkey(&site, body.current_password.as_deref())
        .await
    {
        Ok(started) => Json(started).into_response(),
        Err(refused) => redirected(say_no(refused)),
    }
}

/// A redirect meant for a page, as something the script can follow.
fn redirected(response: Response) -> Response {
    let to = response
        .headers()
        .get("location")
        .and_then(|value| value.to_str().ok());
    match to {
        Some(to) => Json(json!({ "redirect": to })).into_response(),
        None => response,
    }
}

#[derive(Deserialize)]
struct FinishAdding {
    csrf: String,
    token: String,
    credential: NewCredential,
}

async fn finish_adding(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Json(body): Json<FinishAdding>,
) -> Response {
    if !csrf_ok(&jar, &body.csrf) {
        return refuse(EXPIRED);
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return redirected(response),
    };
    let site = match Site::live(&state, &app) {
        Ok(site) => site,
        Err(error) => return server_error(error),
    };
    let person = Person {
        state: &state,
        app: &app,
        client: &client,
        session: &session,
        user: &user,
    };
    match person
        .finish_passkey(&site, &body.token, &body.credential)
        .await
    {
        Ok(()) => redirected(to_account(
            None,
            Some("Passkey added. Use it next time you sign in."),
        )),
        Err(Refused::Because(message)) => refuse(&message),
        Err(refused) => redirected(say_no(refused)),
    }
}

async fn remove(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Path(id): Path<String>,
    Form(form): Form<CsrfForm>,
) -> Response {
    sent_by!(person = state, app, client, jar, &form.csrf);
    let notice = "Passkey removed. You can delete it from your device too.";
    match person.remove_way_in(WayIn::Passkey, &id).await {
        Ok(()) => to_account(None, Some(notice)),
        Err(refused) => say_no(refused),
    }
}
