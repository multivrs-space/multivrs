//! Links in sign-in and verification emails. Opening one only shows a page:
//! mail scanners open links too, so signing in takes a press (which the page
//! makes by itself in the browser that asked).

use axum::extract::{Query, State as AxState};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum::{Form, Router};
use axum_extra::extract::CookieJar;
use serde::Deserialize;

use super::hosted::{
    ASK_COOKIE, csrf, csrf_failed, csrf_ok, finish_sign_in, limited, open_session, safe_return,
    server_error, with_jar,
};
use crate::apps::App;
use crate::html::q;
use crate::ratelimit::MINUTE;
use crate::steps::{self, SIGN_IN_TOKEN, SignedIn, Stage, user_for_email, verified_user};
use crate::users::{self, User};
use crate::verify::{self, Link};
use crate::views::{self, Ctx, LinkPage};
use crate::{Client, HostApp, State};

pub fn router() -> Router<State> {
    Router::new().route("/sign-in/link", get(page).post(open))
}

#[derive(Deserialize)]
struct LinkParams {
    #[serde(default)]
    token: String,
}

pub(super) async fn find(
    state: &State,
    app: &App,
    browser: Option<&str>,
    token: &str,
) -> sqlx::Result<Option<Link>> {
    Ok(verify::peek_link(&state.db, &app.id, token, browser)
        .await?
        .filter(|link| link.verifies_email || app.settings.methods.email_link))
}

fn asked_here(jar: &CookieJar) -> Option<&str> {
    jar.get(ASK_COOKIE).map(|cookie| cookie.value())
}

/// Whether this browser may use the link. One that verifies an address must
/// come back to the browser that signed up: opened elsewhere, it could
/// confirm an account a stranger made, password and all, with your address.
pub(super) fn usable(app: &App, link: &Link) -> bool {
    link.same_browser || !(link.verifies_email || app.settings.email_link_same_browser)
}

async fn page(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    jar: CookieJar,
    Query(params): Query<LinkParams>,
) -> Response {
    if params.token.starts_with(SIGN_IN_TOKEN) {
        return token_page(&state, &app, jar, &params.token).await;
    }
    let link = match find(&state, &app, asked_here(&jar), &params.token).await {
        Ok(link) => link,
        Err(error) => return server_error(error.into()),
    };
    let view = match &link {
        None => LinkPage::Gone,
        Some(link) if !usable(&app, link) => LinkPage::WrongBrowser {
            has_code: link.verifies_email || app.settings.methods.email_code,
        },
        Some(link) => LinkPage::Ready {
            token: &params.token,
            email: &link.email,
            verifies: link.verifies_email,
            at_once: link.same_browser,
        },
    };
    let (jar, csrf) = csrf(&state, jar);
    let ctx = Ctx {
        app: &app,
        csrf: &csrf,
        return_to: "/account",
    };
    with_jar(jar, views::link(&ctx, view))
}

#[derive(Deserialize)]
struct LinkForm {
    csrf: String,
    token: String,
}

async fn open(
    AxState(state): AxState<State>,
    HostApp(app): HostApp,
    client: Client,
    jar: CookieJar,
    Form(form): Form<LinkForm>,
) -> Response {
    if !csrf_ok(&jar, &form.csrf) {
        return csrf_failed();
    }
    let fail =
        |message: &str| Redirect::to(&format!("/sign-in?error={}", q(message))).into_response();
    if limited(&state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return fail("Too many attempts. Wait a minute and try again.");
    }
    if form.token.starts_with(SIGN_IN_TOKEN) {
        return use_token(&state, &app, &client, jar, &form.token).await;
    }
    let link = match find(&state, &app, asked_here(&jar), &form.token).await {
        Ok(Some(link)) if usable(&app, &link) => link,
        Ok(_) => return fail("That link has expired or was already used. Ask for a new one."),
        Err(error) => return server_error(error.into()),
    };
    match verify::use_link(&state.db, &app.id, &form.token).await {
        Ok(true) => {}
        Ok(false) => return fail("That link has expired or was already used. Ask for a new one."),
        Err(error) => return server_error(error.into()),
    }
    let (found, method) = whose(&state, &app, &client, &link).await;
    let return_to = safe_return(link.data["return_to"].as_str());
    match found {
        Ok(Ok(user)) => finish_sign_in(&state, &app, jar, &client, &user, method, &return_to).await,
        Ok(Err(reason)) => fail(&reason),
        Err(error) => server_error(error),
    }
}

/// Who a used link signs in, and how. The inner error is for them to read.
pub(super) async fn whose(
    state: &State,
    app: &App,
    client: &Client,
    link: &Link,
) -> (anyhow::Result<Result<User, String>>, &'static str) {
    if link.verifies_email {
        let found = verified_user(state, app, client, &link.email).await;
        return (found, "email_verification");
    }
    let method = "email_link";
    let found = user_for_email(state, app, client, &link.email, method).await;
    (found, method)
}

/// A link the app's own server made for someone. Opening it only says who for:
/// previews and scanners open links too.
async fn token_page(state: &State, app: &App, jar: CookieJar, token: &str) -> Response {
    let found = async {
        anyhow::Ok(match steps::held(state, app, Stage::Token, token).await? {
            Some(held) => users::by_id(&state.db, &app.id, &held.user_id).await?,
            None => None,
        })
    };
    let user = match found.await {
        Ok(user) => user.filter(|user| !user.banned),
        Err(error) => return server_error(error),
    };
    let who = user.as_ref().map(|user| {
        user.email
            .as_deref()
            .or(user.username.as_deref())
            .unwrap_or(&user.id)
    });
    let view = match who {
        Some(email) => LinkPage::Ready {
            token,
            email,
            verifies: false,
            at_once: false,
        },
        None => LinkPage::Gone,
    };
    let (jar, csrf) = csrf(state, jar);
    let ctx = Ctx {
        app,
        csrf: &csrf,
        return_to: "/account",
    };
    with_jar(jar, views::link(&ctx, view))
}

async fn use_token(
    state: &State,
    app: &App,
    client: &Client,
    jar: CookieJar,
    token: &str,
) -> Response {
    let gone = || {
        let message = "That link has expired or was already used. Ask for a new one.";
        Redirect::to(&format!("/sign-in?error={}", q(message))).into_response()
    };
    let held = match steps::spend(state, app, Stage::Token, token).await {
        Ok(Some(held)) => held,
        Ok(None) => return gone(),
        Err(error) => return server_error(error.into()),
    };
    let user = match users::by_id(&state.db, &app.id, &held.user_id).await {
        Ok(Some(user)) if !user.banned => user,
        Ok(_) => return gone(),
        Err(error) => return server_error(error.into()),
    };
    let signed_in = SignedIn {
        user: &user,
        method: &held.method,
        second: None,
        // The app's server vouches for them.
        two_factor: true,
        acting: held.acting(),
    };
    match open_session(state, app, jar, client, signed_in).await {
        // Checked when the link was made.
        Ok(jar) => (jar, Redirect::to(&held.return_to)).into_response(),
        Err(error) => server_error(error),
    }
}
