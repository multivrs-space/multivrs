//! The hosted page where people ask to be let in.

use axum::Router;
use axum::extract::{Form, Query, State as AxState};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum_extra::extract::CookieJar;
use serde::Deserialize;
use serde_json::json;

use super::hosted::{csrf, csrf_failed, csrf_ok, limited, safe_return, server_error, with_jar};
use crate::apps::{App, SignUpMode};
use crate::html::q;
use crate::ratelimit::TEN_MINUTES;
use crate::users::{self, normalize_email};
use crate::views::{self, Ctx};
use crate::{Client, HostApp, State, audit, challenge, email, invitations, restrictions};

pub fn router() -> Router<State> {
    Router::new().route("/waitlist", get(page).post(join))
}

#[derive(Deserialize)]
struct Params {
    return_to: Option<String>,
    error: Option<String>,
    joined: Option<String>,
}

async fn page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<Params>,
) -> Response {
    let return_to = safe_return(params.return_to.as_deref());
    if app.settings.restrictions.mode != SignUpMode::Waitlist {
        return Redirect::to(&format!("/sign-up?return_to={}", q(&return_to))).into_response();
    }
    let (jar, token) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &token,
        return_to: &return_to,
    };
    let body = if params.joined.is_some() {
        views::waitlist_joined(&ctx)
    } else {
        views::waitlist(&ctx, params.error.as_deref())
    };
    with_jar(jar, body)
}

#[derive(Deserialize)]
struct Join {
    csrf: String,
    return_to: Option<String>,
    email: String,
    proof: Option<String>,
}

/// The page afterwards is the same for everyone, so it never says who has an
/// account or an invitation. Their inbox does.
async fn join(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<Join>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let return_to = safe_return(form.return_to.as_deref());
    let back = |message: &str| {
        Redirect::to(&format!(
            "/waitlist?return_to={}&error={}",
            q(&return_to),
            q(message)
        ))
        .into_response()
    };
    if app.settings.restrictions.mode != SignUpMode::Waitlist {
        return Redirect::to(&format!("/sign-up?return_to={}", q(&return_to))).into_response();
    }
    match challenge::refusal(&state, &app, form.proof.as_deref()).await {
        Ok(None) => {}
        Ok(Some(message)) => return back(message),
        Err(error) => return server_error(error.into()),
    }
    match ask(&state, &app, &client, &form.email).await {
        Ok(Ok(())) => joined(&return_to),
        Ok(Err(message)) => back(message),
        Err(error) => server_error(error),
    }
}

/// Put an address on the list. The inner error is for them to read.
pub(super) async fn ask(
    state: &State,
    app: &App,
    client: &Client,
    typed: &str,
) -> anyhow::Result<Result<(), &'static str>> {
    let Some(address) = normalize_email(typed) else {
        return Ok(Err("Enter a valid email address."));
    };
    if limited(
        state,
        format!("waitlist:ip:{}", client.key()),
        10,
        TEN_MINUTES,
    ) {
        return Ok(Err(
            "Too many requests from this network. Wait a few minutes and try again.",
        ));
    }
    if let Some(reason) = restrictions::blocked(&app.settings, &address) {
        return Ok(Err(reason));
    }
    let mails_left = !limited(
        state,
        format!("waitlist:{}:{address}", app.id),
        3,
        TEN_MINUTES,
    );
    if users::by_email(&state.db, &app.id, &address)
        .await?
        .is_some()
    {
        if mails_left {
            let notice = email::already_registered(app.display_name());
            email::send(state, app, &address, &notice).await?;
        }
    } else if restrictions::refusal(&state.db, app, &address)
        .await?
        .is_none()
    {
        if mails_left {
            invitations::send(state, app, &address).await?;
        }
    } else if invitations::ask(&state.db, &app.id, &address).await? {
        let data = json!({ "email": address });
        audit::log(&state.db, &app.id, None, "waitlist.joined", client, data).await;
    }
    Ok(Ok(()))
}

/// "You're on the list."
pub(super) fn joined(return_to: &str) -> Response {
    Redirect::to(&format!("/waitlist?joined=1&return_to={}", q(return_to))).into_response()
}
