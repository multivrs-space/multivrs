//! Ways in beside signing in: going on as a guest, agreeing to the app's
//! terms, and the puzzle a browser solves to show it isn't a bot.

use axum::extract::{Form, Query, State as AxState};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use axum_extra::extract::CookieJar;
use serde::Deserialize;
use serde_json::Value;

use super::hosted::{
    csrf, csrf_failed, csrf_ok, current_session, open_session, safe_return, server_error, with_jar,
};
use crate::html::q;
use crate::steps::SignedIn;
use crate::views::{self, Ctx};
use crate::{Client, HostApp, State, challenge, guests, users};

pub fn router() -> Router<State> {
    Router::new()
        .route("/challenge", get(puzzle))
        .route("/sign-in/guest", post(guest))
        .route("/account/terms", get(terms_page).post(accept))
}

async fn puzzle(AxState(state): AxState<State>, HostApp(app): HostApp) -> Json<Value> {
    Json(challenge::issue(&state, &app))
}

#[derive(Deserialize)]
struct GuestForm {
    csrf: String,
    return_to: Option<String>,
    proof: Option<String>,
}

async fn guest(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<GuestForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    // The app asked for someone to sign in; this says a guest will do.
    let onwards = return_to.replacen("/oauth/authorize?", "/oauth/authorize?as_guest=1&", 1);
    match current_session(&state, &app, &jar).await {
        Ok(Some(_)) => return Redirect::to(&onwards).into_response(),
        Ok(None) => {}
        Err(error) => return server_error(error),
    }
    let back = |message: &str| {
        Redirect::to(&format!(
            "/sign-in?return_to={}&error={}",
            q(&return_to),
            q(message)
        ))
        .into_response()
    };
    match challenge::refusal(&state, &app, form.proof.as_deref()).await {
        Ok(None) => {}
        Ok(Some(message)) => return back(message),
        Err(error) => return server_error(error.into()),
    }
    let user = match guests::create(&state, &app, &client).await {
        Ok(Ok(user)) => user,
        Ok(Err(message)) => return back(message),
        Err(error) => return server_error(error),
    };
    let signed_in = SignedIn {
        user: &user,
        method: "guest",
        second: None,
        two_factor: false,
        acting: None,
    };
    match open_session(&state, &app, jar, &client, signed_in).await {
        Ok(jar) => (jar, Redirect::to(&onwards)).into_response(),
        Err(error) => server_error(error),
    }
}

#[derive(Deserialize)]
struct TermsParams {
    return_to: Option<String>,
}

fn to_sign_in(return_to: &str) -> Response {
    Redirect::to(&format!("/sign-in?return_to={}", q(return_to))).into_response()
}

async fn terms_page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<TermsParams>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    match current_session(&state, &app, &jar).await {
        Ok(Some((session, user))) if session.actor.is_none() && app.needs_terms(&user) => {}
        Ok(Some(_)) => return Redirect::to(&return_to).into_response(),
        Ok(None) => return to_sign_in(&return_to),
        Err(error) => return server_error(error),
    }
    let (jar, csrf) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &csrf,
        return_to: &return_to,
    };
    with_jar(jar, views::terms(&ctx))
}

#[derive(Deserialize)]
struct TermsForm {
    csrf: String,
    return_to: Option<String>,
}

async fn accept(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Form(form): Form<TermsForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let user = match current_session(&state, &app, &jar).await {
        Ok(Some((session, user))) if session.actor.is_none() => user,
        Ok(Some(_)) => return Redirect::to(&return_to).into_response(),
        Ok(None) => return to_sign_in(&return_to),
        Err(error) => return server_error(error),
    };
    match users::accept_terms(&state.db, &user.id).await {
        Ok(()) => Redirect::to(&return_to).into_response(),
        Err(error) => server_error(error.into()),
    }
}
