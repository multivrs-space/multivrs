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

use super::hosted::{
    CsrfForm, csrf_failed, csrf_ok, limited, open_session, prove, require_session, safe_return,
    server_error, tell, to_account,
};
use crate::passkeys::{self, Answer, NewCredential};
use crate::ratelimit::{MINUTE, TEN_MINUTES};
use crate::steps::SignedIn;
use crate::users::{self, WayIn};
use crate::{Client, HostApp, State, audit, views};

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
const OFF: &str = "Passkeys are turned off for this app.";
const NOT_RECOGNISED: &str = "That passkey isn't recognised. Sign in another way.";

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
    if !app.settings.methods.passkey {
        return refuse(OFF);
    }
    if limited(&state, format!("passkey:ip:{}", client.key()), 60, MINUTE) {
        return refuse("Too many attempts. Wait a minute and try again.");
    }
    match passkeys::start_sign_in(&state, &app).await {
        Ok(started) => Json(started).into_response(),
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
    if !app.settings.methods.passkey {
        return refuse(OFF);
    }
    if limited(&state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return refuse("Too many attempts. Wait a minute and try again.");
    }
    let found = match passkeys::finish_sign_in(&state, &app, &body.token, &body.credential).await {
        Ok(Some(user_id)) => users::by_id(&state.db, &app.id, &user_id).await,
        Ok(None) => Ok(None),
        Err(error) => return server_error(error),
    };
    let user = match found {
        Ok(Some(user)) => user,
        Ok(None) => {
            audit::log(
                &state.db,
                &app.id,
                None,
                "sign_in.failed",
                &client,
                json!({ "method": "passkey" }),
            )
            .await;
            return refuse(NOT_RECOGNISED);
        }
        Err(error) => return server_error(error.into()),
    };
    if user.banned {
        return refuse("This account can't sign in.");
    }
    let signed_in = SignedIn {
        user: &user,
        method: "passkey",
        second: None,
        two_factor: true,
    };
    match open_session(&state, &app, jar, &client, signed_in).await {
        Ok(jar) => {
            let redirect = safe_return(body.return_to.as_deref());
            (jar, Json(json!({ "redirect": redirect }))).into_response()
        }
        Err(error) => server_error(error.into()),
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
    jar: CookieJar,
    Json(body): Json<StartAdding>,
) -> Response {
    if !csrf_ok(&jar, &body.csrf) {
        return refuse(EXPIRED);
    }
    if !app.settings.methods.passkey {
        return refuse(OFF);
    }
    let (session, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return redirected(response),
    };
    if limited(&state, format!("passkey:{}", user.id), 20, TEN_MINUTES) {
        return refuse("Too many attempts. Wait a few minutes and try again.");
    }
    let password = body.current_password.as_deref();
    let notice = "Sign in again to add a passkey.";
    if let Err(response) = prove(&state, &app, &session, &user, password, notice).await {
        return redirected(response);
    }
    match passkeys::start_adding(&state, &app, &user).await {
        Ok(started) => Json(started).into_response(),
        Err(error) => server_error(error),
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
    let (_, user) = match require_session(&state, &app, &jar).await {
        Ok(found) => found,
        Err(response) => return redirected(response),
    };
    let name = views::device(client.user_agent.as_deref()).name;
    let added =
        passkeys::finish_adding(&state, &app, &user, &body.token, &body.credential, &name).await;
    match added {
        Ok(true) => {}
        Ok(false) => return refuse("That passkey couldn't be added. Try again."),
        Err(error) => return server_error(error),
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "passkey.added",
        &client,
        json!({ "name": name }),
    )
    .await;
    tell(&state, &app, &user, "New passkey", "A passkey was added").await;
    redirected(to_account(
        None,
        Some("Passkey added. Use it next time you sign in."),
    ))
}

async fn remove(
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
    match users::remove_way_in(&state.db, &app, &user.id, WayIn::Passkey, &id).await {
        Ok(true) => {
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "passkey.removed",
                &client,
                json!({}),
            )
            .await;
            to_account(
                None,
                Some("Passkey removed. You can delete it from your device too."),
            )
        }
        Ok(false) => to_account(
            Some("You need at least one other way to sign in first."),
            None,
        ),
        Err(error) => server_error(error),
    }
}
