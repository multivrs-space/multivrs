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
use crate::{Client, State, audit, import, sessions};

pub fn router() -> Router<State> {
    Router::new()
        .route("/v1/users", get(list_users))
        .route("/v1/users/import", post(import_users))
        .route(
            "/v1/users/{id}",
            get(get_user).patch(update_user).delete(delete_user),
        )
        .route("/v1/users/{id}/sessions", get(user_sessions))
        .route("/v1/users/{id}/sign-in-tokens", post(new_sign_in_token))
        .route("/v1/users/{id}/act-as", post(act_as))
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
    /// The app's own id for someone, whole.
    external_id: Option<String>,
}

async fn list_users(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    Query(params): Query<ListParams>,
) -> ApiResult<Json<Value>> {
    if let Some(external_id) = &params.external_id {
        let row: Option<User> = sqlx::query_as(&format!(
            "SELECT {USER_COLUMNS} FROM users WHERE app_id = $1 AND external_id = $2"
        ))
        .bind(&app.id)
        .bind(external_id)
        .fetch_optional(&state.db)
        .await?;
        let total = i64::from(row.is_some());
        let rows: Vec<User> = row.into_iter().collect();
        return Ok(Json(json!({ "data": rows, "total": total })));
    }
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

/// Up to 100 at a time.
async fn import_users(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    client: Client,
    Json(body): Json<import::Body>,
) -> ApiResult<Json<Value>> {
    let done = import::run(&state, &app, body).await?;
    let counts = json!({
        "by": "server_api",
        "created": done.created.len(),
        "skipped": done.skipped.len(),
    });
    audit::log(&state.db, &app.id, None, "users.imported", &client, counts).await;
    Ok(Json(json!(done)))
}

#[derive(Deserialize)]
struct UpdateUser {
    username: Option<String>,
    #[serde(default, deserialize_with = "or_null")]
    external_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "or_null")]
    name: Option<Option<String>>,
    #[serde(default, deserialize_with = "or_null")]
    image_url: Option<Option<String>>,
    public_metadata: Option<Value>,
    private_metadata: Option<Value>,
    unsafe_metadata: Option<Value>,
}

/// Tells null, which clears it, from left out.
fn or_null<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(from).map(Some)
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
    let external_id = match body.external_id {
        Some(id) => id.filter(|id| !id.is_empty()),
        None => current.external_id,
    };
    if external_id.as_ref().is_some_and(|id| id.len() > 200) {
        return Err(ApiError::BadRequest(
            "invalid_external_id",
            "Use an external_id up to 200 characters.".into(),
        ));
    }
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
    let user = sqlx::query_as::<_, User>(&format!(
        "UPDATE users SET name = $3, image_url = $4, public_metadata = $5, private_metadata = $6, unsafe_metadata = $7, \
         external_id = $8, updated_at = now() WHERE app_id = $1 AND id = $2 RETURNING {USER_COLUMNS}"
    ))
    .bind(&app.id)
    .bind(&id)
    .bind(body.name.unwrap_or(current.name))
    .bind(body.image_url.unwrap_or(current.image_url))
    .bind(public.unwrap_or(current.public_metadata))
    .bind(private.unwrap_or(current.private_metadata))
    .bind(unsafe_.unwrap_or(current.unsafe_metadata))
    .bind(external_id)
    .fetch_one(&state.db)
    .await
    .map_err(|error| match error.as_database_error() {
        Some(taken) if taken.is_unique_violation() => ApiError::BadRequest(
            "external_id_taken",
            "Someone else in this app has that external_id.".into(),
        ),
        _ => error.into(),
    })?;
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
    let (return_to, path) = destination(&app, body.return_to)?;
    let held = Held {
        user_id: user.id.clone(),
        method: "sign_in_token".into(),
        return_to,
        second: None,
        ..Default::default()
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

/// Where a link leads once it's used, and that as a path on the app's own
/// site, when we know where its page is and they stay there.
fn destination(app: &App, to: Option<String>) -> ApiResult<(String, Option<String>)> {
    let Some(to) = to else {
        return Ok(("/account".into(), Some("/".into())));
    };
    if to.starts_with('/') {
        let safe = hosted::safe_return(Some(&to));
        return Ok((safe.clone(), Some(safe)));
    }
    if !apps::redirect_allowed(app, &to) {
        return Err(ApiError::BadRequest(
            "redirect_not_allowed",
            "Add that address to the app's redirect URLs first.".into(),
        ));
    }
    let path = path_beside(app, &to);
    Ok((to, path))
}

#[derive(Deserialize)]
pub(super) struct ActAs {
    /// Who is doing it: your own id or name for them.
    #[serde(default)]
    pub actor: String,
    /// How long they stay signed in as this user. An hour unless told otherwise.
    session_minutes: Option<i32>,
    return_to: Option<String>,
}

/// A link that signs one of the app's own people in as this user.
async fn act_as(
    AxState(state): AxState<State>,
    SecretKeyApp(app): SecretKeyApp,
    Path(id): Path<String>,
    Json(body): Json<ActAs>,
) -> ApiResult<Json<Value>> {
    make_act_as(&state, &app, &id, body).await
}

/// Good for ten minutes, once.
pub(super) async fn make_act_as(
    state: &State,
    app: &App,
    id: &str,
    body: ActAs,
) -> ApiResult<Json<Value>> {
    const OPEN_WITHIN: i32 = 10;
    let actor = body.actor.trim();
    if actor.is_empty() || actor.chars().count() > 100 {
        return Err(ApiError::BadRequest(
            "invalid_actor",
            "Say who is doing this, in up to 100 characters.".into(),
        ));
    }
    let minutes = body.session_minutes.unwrap_or(60);
    if !(1..=8 * 60).contains(&minutes) {
        return Err(ApiError::BadRequest(
            "invalid_expiry",
            "Someone can be signed in as a user for a minute to 8 hours.".into(),
        ));
    }
    let user = users::by_id(&state.db, &app.id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    if user.banned || user.guest {
        return Err(ApiError::BadRequest(
            "cannot_act_as",
            "You can't sign in as a banned user or a guest.".into(),
        ));
    }
    let (return_to, path) = destination(app, body.return_to)?;
    let held = Held {
        user_id: user.id,
        method: "acting".into(),
        return_to,
        actor: Some(actor.into()),
        actor_minutes: Some(minutes),
        ..Default::default()
    };
    let token = steps::hold(state, app, Stage::Token, &held, OPEN_WITHIN).await?;
    Ok(Json(json!({
        "url": steps::link_url(app, &state.config, &token, path.as_deref()),
        "token": token,
        "expires_in": OPEN_WITHIN * 60,
        "session_minutes": minutes,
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
