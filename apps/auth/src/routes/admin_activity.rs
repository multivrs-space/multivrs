//! The admin API's view of what happens in an app: its users, its numbers
//! and its log.

use axum::extract::{Path, Query, State as AxState};
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::activity::{self, By};
use crate::error::{ApiError, ApiResult};
use crate::routes::admin::{Admin, load};
use crate::routes::server::{ActAs, make_act_as};
use crate::users::{self, Sort};
use crate::{State, passkeys, second_factor, sessions};

pub fn router() -> Router<State> {
    Router::new()
        .route("/admin/active-users", get(active_users))
        .route("/admin/hidden-badges", get(hidden_badges))
        .route("/admin/emails-sent", get(emails_sent))
        .route("/admin/apps/{id}/overview", get(overview))
        .route("/admin/apps/{id}/logs", get(logs))
        .route("/admin/apps/{id}/users", get(list_users))
        .route(
            "/admin/apps/{id}/users/{user_id}",
            get(get_user).delete(delete_user),
        )
        .route("/admin/apps/{id}/users/{user_id}/banned", put(set_banned))
        .route(
            "/admin/apps/{id}/users/{user_id}/two-factor",
            delete(reset_two_factor),
        )
        .route("/admin/apps/{id}/users/{user_id}/sign-out", post(sign_out))
        .route("/admin/apps/{id}/users/{user_id}/act-as", post(act_as))
}

#[derive(Deserialize)]
struct Since {
    since: DateTime<Utc>,
}

#[derive(sqlx::FromRow, Serialize)]
struct ActiveApp {
    id: String,
    owner_account: String,
    project_id: Option<String>,
    active: i64,
}

/// How many people used each app since a moment, for billing. Development
/// users are never counted.
async fn active_users(
    AxState(state): AxState<State>,
    _: Admin,
    Query(Since { since }): Query<Since>,
) -> ApiResult<Json<Value>> {
    let apps: Vec<ActiveApp> = sqlx::query_as(
        "SELECT a.id, a.owner_account, a.project_id, count(*) AS active \
         FROM users u JOIN apps a ON a.id = u.app_id \
         WHERE a.environment = 'production' AND u.last_active_at >= $1 \
         GROUP BY a.id",
    )
    .bind(since)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": apps })))
}

#[derive(sqlx::FromRow, Serialize)]
struct EmailsSent {
    id: String,
    owner_account: String,
    project_id: Option<String>,
    sent: i64,
    paused: bool,
}

/// How many emails each app sent since a day, both environments, and
/// whether its sign-in emails are paused, for billing.
async fn emails_sent(
    AxState(state): AxState<State>,
    _: Admin,
    Query(Since { since }): Query<Since>,
) -> ApiResult<Json<Value>> {
    let apps: Vec<EmailsSent> = sqlx::query_as(
        "SELECT a.id, a.owner_account, a.project_id, \
         coalesce(sum(c.sent) FILTER (WHERE c.day >= $1::date), 0)::bigint AS sent, \
         coalesce((a.settings -> 'limits' ->> 'sign_in_emails_paused')::boolean, false) AS paused \
         FROM apps a LEFT JOIN email_counts c ON c.app_id = a.id \
         GROUP BY a.id",
    )
    .bind(since)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": apps })))
}

#[derive(sqlx::FromRow, Serialize)]
struct HiddenBadge {
    id: String,
    owner_account: String,
    project_id: Option<String>,
}

/// Apps whose pages leave "Secured by Multivrs" off, so billing can check
/// their accounts still pay for that.
async fn hidden_badges(AxState(state): AxState<State>, _: Admin) -> ApiResult<Json<Value>> {
    let apps: Vec<HiddenBadge> = sqlx::query_as(
        "SELECT id, owner_account, project_id FROM apps \
         WHERE (settings -> 'branding' ->> 'hide_badge')::boolean",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": apps })))
}

#[derive(sqlx::FromRow, Serialize)]
struct UserCounts {
    total: i64,
    new: i64,
    active: i64,
}

#[derive(Deserialize)]
struct OverviewParams {
    #[serde(default)]
    by: By,
}

/// How many people there are now, and how that and sign-ins moved over time.
async fn overview(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
    Query(OverviewParams { by }): Query<OverviewParams>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let users: UserCounts = sqlx::query_as(
        "SELECT count(*) AS total, \
         count(*) FILTER (WHERE created_at > now() - interval '30 days') AS new, \
         count(*) FILTER (WHERE last_active_at > now() - interval '30 days') AS active \
         FROM users WHERE app_id = $1",
    )
    .bind(&id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "by": by,
        "users": users,
        "periods": activity::periods(&state.db, &id, by).await?,
        "retention": activity::retention(&state.db, &id, by).await?,
    })))
}

#[derive(Deserialize)]
struct UserSearch {
    query: Option<String>,
    #[serde(default)]
    sort: Sort,
    /// "asc" for the oldest first.
    order: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

async fn list_users(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
    Query(params): Query<UserSearch>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let (rows, total) = users::search(
        &state.db,
        &id,
        params.query.as_deref(),
        (params.sort, params.order.as_deref() == Some("asc")),
        params.limit.unwrap_or(50).clamp(1, 200),
        params.offset.unwrap_or(0).max(0),
    )
    .await?;
    Ok(Json(json!({ "data": rows, "total": total })))
}

async fn get_user(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, user_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let user = users::by_id(&state.db, &id, &user_id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let two_factor = second_factor::status(&state.db, &id, &user_id)
        .await?
        .map(|status| json!({ "on_since": status.on_since, "codes_left": status.codes_left }));
    Ok(Json(json!({
        "user": user,
        "identities": users::identities(&state.db, &id, &user_id).await?,
        "passkeys": passkeys::list(&state.db, &id, &user_id).await?,
        "two_factor": two_factor,
        "sessions": sessions::list_for_user(&state.db, &id, &user_id).await?,
    })))
}

async fn delete_user(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, user_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    if !users::delete(&state.db, &id, &user_id).await? {
        return Err(ApiError::NotFound);
    }
    admin
        .log(&state, &id, Some(&user_id), "user.deleted", json!({}))
        .await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Banned {
    banned: bool,
}

async fn set_banned(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, user_id)): Path<(String, String)>,
    Json(Banned { banned }): Json<Banned>,
) -> ApiResult<StatusCode> {
    if !users::set_banned(&state.db, &id, &user_id, banned).await? {
        return Err(ApiError::NotFound);
    }
    let action = if banned {
        "user.banned"
    } else {
        "user.unbanned"
    };
    admin
        .log(&state, &id, Some(&user_id), action, json!({}))
        .await;
    Ok(StatusCode::NO_CONTENT)
}

/// For someone locked out: they lost their phone and their backup codes.
/// They sign in with the first factor alone until they set it up again.
async fn reset_two_factor(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, user_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    if !second_factor::turn_off(&mut tx, &id, &user_id).await? {
        return Err(ApiError::NotFound);
    }
    tx.commit().await?;
    admin
        .log(&state, &id, Some(&user_id), "two_factor.reset", json!({}))
        .await;
    Ok(StatusCode::NO_CONTENT)
}

/// Someone from the dashboard, signing in as this user.
async fn act_as(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, user_id)): Path<(String, String)>,
    Json(mut body): Json<ActAs>,
) -> ApiResult<Json<Value>> {
    let app = load(&state, &id).await?;
    // The dashboard gives a name to show, or only who it's acting for.
    if body.actor.trim().is_empty() {
        body.actor = admin.actor.clone().unwrap_or_default();
    }
    make_act_as(&state, &app, &user_id, body).await
}

async fn sign_out(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, user_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    users::by_id(&state.db, &id, &user_id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let count = sessions::revoke_all(&state.db, &id, &user_id, None).await?;
    admin
        .log(
            &state,
            &id,
            Some(&user_id),
            "session.revoked_all",
            json!({ "count": count }),
        )
        .await;
    Ok(Json(json!({ "revoked": count })))
}

#[derive(Deserialize)]
struct LogParams {
    /// "failures", "users" or "dashboard"; everything when left out.
    kind: Option<String>,
    user_id: Option<String>,
    /// Entries older than this id, for the next page.
    before: Option<i64>,
    limit: Option<i64>,
}

#[derive(sqlx::FromRow, Serialize)]
struct LogRow {
    id: i64,
    action: String,
    user_id: Option<String>,
    /// The address as it is now; gone once the user is deleted.
    email: Option<String>,
    ip: Option<String>,
    user_agent: Option<String>,
    data: Value,
    at: DateTime<Utc>,
}

async fn logs(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
    Query(params): Query<LogParams>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let limit = params.limit.unwrap_or(50).clamp(1, 200);
    let mut rows: Vec<LogRow> = sqlx::query_as(
        "SELECT l.id, l.action, l.user_id, u.email, l.ip, l.user_agent, l.data, l.at \
         FROM audit_log l LEFT JOIN users u ON u.id = l.user_id AND u.app_id = l.app_id \
         WHERE l.app_id = $1 AND ($2::bigint IS NULL OR l.id < $2) AND ($3::text IS NULL OR l.user_id = $3) \
         AND CASE $4::text WHEN 'failures' THEN l.action = 'sign_in.failed' \
            WHEN 'dashboard' THEN l.data->>'by' = 'dashboard' \
            WHEN 'users' THEN l.data->>'by' IS DISTINCT FROM 'dashboard' ELSE true END \
         ORDER BY l.id DESC LIMIT $5",
    )
    .bind(&id)
    .bind(params.before)
    .bind(&params.user_id)
    .bind(&params.kind)
    .bind(limit + 1)
    .fetch_all(&state.db)
    .await?;
    let more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let next = more.then(|| rows.last().map(|row| row.id)).flatten();
    Ok(Json(json!({ "data": rows, "next": next })))
}
