//! The server API an app calls with its secret key: read and manage its own
//! users and sessions. Every query is scoped to the key's app.

use axum::extract::{FromRequestParts, Path, Query, State as AxState};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::apps::{self, App};
use crate::error::{ApiError, ApiResult};
use crate::routes::hosted;
use crate::steps::{self, Held, Stage};
use crate::users::{self, USER_COLUMNS, User};
use crate::{Client, State, audit, sessions};

pub fn router() -> Router<State> {
    Router::new()
        .route("/v1/users", get(list_users))
        .route(
            "/v1/users/{id}",
            get(get_user).patch(update_user).delete(delete_user),
        )
        .route("/v1/users/{id}/sessions", get(user_sessions))
        .route("/v1/users/{id}/sign-in-tokens", post(new_sign_in_token))
        .route("/v1/sessions/{id}", get(get_session))
        .route("/v1/sessions/{id}/revoke", post(revoke_session))
}

/// The app a `Bearer sk_…` secret key belongs to.
pub struct SecretKeyApp(pub App);

impl FromRequestParts<State> for SecretKeyApp {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Self::Rejection> {
        let key = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .filter(|key| key.starts_with("sk_"))
            .ok_or(ApiError::Unauthorized)?;
        apps::by_key(&state.db, "secret", key.trim())
            .await?
            .map(Self)
            .ok_or(ApiError::Unauthorized)
    }
}

#[derive(Deserialize)]
struct ListParams {
    limit: Option<i64>,
    offset: Option<i64>,
    email: Option<String>,
}

async fn list_users(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    Query(params): Query<ListParams>,
) -> ApiResult<Json<Value>> {
    let limit = params.limit.unwrap_or(50).clamp(1, 500);
    let offset = params.offset.unwrap_or(0).max(0);
    let (rows, total) = users::search(
        &state.db,
        &app.id,
        params.email.as_deref(),
        Default::default(),
        limit,
        offset,
    )
    .await?;
    Ok(Json(json!({ "data": rows, "total": total })))
}

async fn get_user(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let user = users::by_id(&state.db, &app.id, &id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let identities = users::identities(&state.db, &app.id, &id).await?;
    let mut body = serde_json::to_value(&user).map_err(anyhow::Error::from)?;
    body["identities"] = serde_json::to_value(identities).map_err(anyhow::Error::from)?;
    Ok(Json(body))
}

#[derive(Deserialize)]
struct UpdateUser {
    username: Option<String>,
    name: Option<Option<String>>,
    image_url: Option<Option<String>>,
    public_metadata: Option<Value>,
    private_metadata: Option<Value>,
    unsafe_metadata: Option<Value>,
}

pub fn metadata(value: Option<Value>) -> ApiResult<Option<Value>> {
    match value {
        Some(value) if !value.is_object() => Err(ApiError::BadRequest(
            "invalid_metadata",
            "Metadata must be a JSON object.".into(),
        )),
        Some(value) if value.to_string().len() > 8 * 1024 => Err(ApiError::BadRequest(
            "metadata_too_large",
            "Metadata must be under 8 KB.".into(),
        )),
        other => Ok(other),
    }
}

async fn update_user(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    Path(id): Path<String>,
    Json(body): Json<UpdateUser>,
) -> ApiResult<Json<User>> {
    let current = users::by_id(&state.db, &app.id, &id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let public = metadata(body.public_metadata)?;
    let private = metadata(body.private_metadata)?;
    let unsafe_ = metadata(body.unsafe_metadata)?;
    if let Some(username) = &body.username {
        let username = users::normalize_username(username)
            .map_err(|reason| ApiError::BadRequest("invalid_username", reason.into()))?;
        if !users::set_username(&state.db, &app.id, &id, &username).await? {
            return Err(ApiError::BadRequest(
                "username_taken",
                "That username is taken.".into(),
            ));
        }
    }
    let user: User = sqlx::query_as(&format!(
        "UPDATE users SET name = $3, image_url = $4, public_metadata = $5, private_metadata = $6, unsafe_metadata = $7, \
         updated_at = now() WHERE app_id = $1 AND id = $2 RETURNING {USER_COLUMNS}"
    ))
    .bind(&app.id)
    .bind(&id)
    .bind(body.name.unwrap_or(current.name))
    .bind(body.image_url.unwrap_or(current.image_url))
    .bind(public.unwrap_or(current.public_metadata))
    .bind(private.unwrap_or(current.private_metadata))
    .bind(unsafe_.unwrap_or(current.unsafe_metadata))
    .fetch_one(&state.db)
    .await?;
    Ok(Json(user))
}

async fn delete_user(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    client: Client,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    if !users::delete(&state.db, &app.id, &id).await? {
        return Err(ApiError::NotFound);
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&id),
        "user.deleted",
        &client,
        json!({ "by": "server_api" }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn user_sessions(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let list = sessions::list_for_user(&state.db, &app.id, &id).await?;
    Ok(Json(json!({ "data": list })))
}

#[derive(Deserialize)]
struct NewSignInToken {
    /// How long it works. A day unless told otherwise.
    expires_in_minutes: Option<i32>,
    /// Where its link leads: a path on the sign-in domain, or an address the
    /// app allows.
    return_to: Option<String>,
}

/// A link that signs one person in, once: to help them in support, or to
/// bring them over from another app or device.
async fn new_sign_in_token(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    client: Client,
    Path(id): Path<String>,
    Json(body): Json<NewSignInToken>,
) -> ApiResult<Json<Value>> {
    let user = users::by_id(&state.db, &app.id, &id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let minutes = body.expires_in_minutes.unwrap_or(24 * 60);
    if !(1..=30 * 24 * 60).contains(&minutes) {
        return Err(ApiError::BadRequest(
            "invalid_expiry",
            "A sign-in link can last from a minute to 30 days.".into(),
        ));
    }
    let body_to = body.return_to.clone();
    let return_to = match body.return_to {
        Some(to) if to.starts_with('/') => hosted::safe_return(Some(&to)),
        Some(to) if apps::redirect_allowed(&app, &to) => to,
        Some(_) => {
            return Err(ApiError::BadRequest(
                "redirect_not_allowed",
                "Add that address to the app's redirect URLs first.".into(),
            ));
        }
        None => "/account".into(),
    };
    // On the app's own page, when we know where that is and they stay on its site.
    let path = match body_to.as_deref() {
        None => Some("/".to_string()),
        Some(to) if to.starts_with('/') => Some(return_to.clone()),
        Some(to) => path_beside(&app, to),
    };
    let held = Held {
        user_id: user.id.clone(),
        method: "sign_in_token".into(),
        return_to,
        second: None,
    };
    let token = steps::hold(&state, &app, Stage::Token, &held, minutes).await?;
    let data = json!({ "by": "server_api" });
    let who = Some(user.id.as_str());
    audit::log(&state.db, &app.id, who, "sign_in_token.made", &client, data).await;
    Ok(Json(json!({
        "url": steps::link_url(&app, &state.config, &token, path.as_deref()),
        "token": token,
        "expires_in": minutes * 60,
    })))
}

/// The path of an address on the same site as the app's sign-in page.
fn path_beside(app: &apps::App, address: &str) -> Option<String> {
    let page = url::Url::parse(app.settings.pages.sign_in_url.as_deref()?).ok()?;
    let to = url::Url::parse(address).ok()?;
    (to.origin() == page.origin()).then(|| to[url::Position::BeforePath..].to_string())
}

/// For apps that cannot accept a token living out its 60 seconds after
/// sign-out: ask whether the session behind it is still live.
async fn get_session(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    Path(id): Path<String>,
) -> ApiResult<Json<sessions::Session>> {
    sessions::by_id(&state.db, &app.id, &id)
        .await?
        .map(Json)
        .ok_or(ApiError::NotFound)
}

async fn revoke_session(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    client: Client,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    if !sessions::revoke(&state.db, &app.id, &id).await? {
        return Err(ApiError::NotFound);
    }
    audit::log(
        &state.db,
        &app.id,
        None,
        "session.revoked",
        &client,
        json!({ "session_id": id, "by": "server_api" }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}
