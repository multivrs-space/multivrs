//! What the dashboard manages about an app's own server: the checks it's
//! asked to make, and the log it's sent.

use axum::extract::{Path, Query, State as AxState};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::admin::{Admin, load};
use crate::error::{ApiError, ApiResult};
use crate::hooks::{self, Hook, Kind};
use crate::log_stream::{self, Entry, Stream};
use crate::organizations::bad;
use crate::{State, crypto, import, outside, webhooks};

type Answer = ApiResult<Json<Value>>;

pub fn router() -> Router<State> {
    Router::new()
        .route("/admin/apps/{id}/hooks", get(list))
        .route("/admin/apps/{id}/hooks/{kind}", put(save).delete(remove))
        .route(
            "/admin/apps/{id}/hooks/{kind}/secret",
            get(secret).post(rotate),
        )
        .route("/admin/apps/{id}/hooks/{kind}/test", post(test))
        .route(
            "/admin/apps/{id}/log-stream",
            get(stream).put(save_stream).delete(stop_stream),
        )
        .route("/admin/apps/{id}/log-stream/secret", get(stream_secret))
        .route("/admin/apps/{id}/log-stream/test", post(test_stream))
        .route("/admin/apps/{id}/logs.csv", get(csv))
        .route("/admin/apps/{id}/users/import", post(import_users))
}

fn address(state: &State, url: &str) -> ApiResult<String> {
    let url = url.trim();
    if outside::url_ok(url, state.config.allow_local_urls) {
        return Ok(url.into());
    }
    Err(bad(
        "invalid_url",
        "Use a public https address, such as https://example.com/api/auth.",
    ))
}

fn kind_of(name: &str) -> ApiResult<Kind> {
    Kind::of(name).ok_or(ApiError::NotFound)
}

fn opened(state: &State, sealed: &[u8]) -> ApiResult<String> {
    let plain = crypto::decrypt(&state.config.encryption_key, sealed)?;
    Ok(String::from_utf8(plain).map_err(anyhow::Error::from)?)
}

fn sealed(state: &State, plain: &str) -> ApiResult<Vec<u8>> {
    Ok(crypto::encrypt(
        &state.config.encryption_key,
        plain.as_bytes(),
    )?)
}

#[derive(sqlx::FromRow, Serialize)]
struct Saved {
    kind: String,
    url: String,
    enabled: bool,
    let_in: bool,
    last_error: Option<String>,
    last_error_at: Option<DateTime<Utc>>,
}

async fn list(AxState(state): AxState<State>, _: Admin, Path(id): Path<String>) -> Answer {
    load(&state, &id).await?;
    let rows: Vec<Saved> = sqlx::query_as(
        "SELECT kind, url, enabled, let_in, last_error, last_error_at FROM hooks WHERE app_id = $1 ORDER BY kind DESC",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": rows })))
}

#[derive(Deserialize)]
struct Save {
    url: String,
    #[serde(default = "yes")]
    enabled: bool,
    #[serde(default)]
    let_in: bool,
}

fn yes() -> bool {
    true
}

/// The secret is given once, when it's first added.
async fn save(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, kind)): Path<(String, String)>,
    Json(body): Json<Save>,
) -> Answer {
    load(&state, &id).await?;
    let kind = kind_of(&kind)?.as_str();
    let url = address(&state, &body.url)?;
    let secret = webhooks::new_secret();
    let new: bool = sqlx::query_scalar(
        "INSERT INTO hooks (app_id, kind, url, enabled, let_in, secret_enc) VALUES ($1, $2, $3, $4, $5, $6) \
         ON CONFLICT (app_id, kind) DO UPDATE SET url = EXCLUDED.url, enabled = EXCLUDED.enabled, \
         let_in = EXCLUDED.let_in, last_error = NULL, last_error_at = NULL RETURNING xmax = 0",
    )
    .bind(&id)
    .bind(kind)
    .bind(&url)
    .bind(body.enabled)
    .bind(body.let_in)
    .bind(sealed(&state, &secret)?)
    .fetch_one(&state.db)
    .await?;
    let data = json!({ "kind": kind, "url": url, "enabled": body.enabled });
    admin.log(&state, &id, None, "hook.saved", data).await;
    Ok(Json(json!({ "secret": new.then_some(secret) })))
}

async fn remove(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, kind)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let gone = sqlx::query("DELETE FROM hooks WHERE app_id = $1 AND kind = $2")
        .bind(&id)
        .bind(&kind)
        .execute(&state.db)
        .await?;
    if gone.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    let data = json!({ "kind": kind });
    admin.log(&state, &id, None, "hook.removed", data).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn find(state: &State, id: &str, kind: &str) -> ApiResult<Hook> {
    sqlx::query_as("SELECT url, secret_enc, let_in FROM hooks WHERE app_id = $1 AND kind = $2")
        .bind(id)
        .bind(kind)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::NotFound)
}

async fn secret(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, kind)): Path<(String, String)>,
) -> Answer {
    let hook = find(&state, &id, &kind).await?;
    let secret = opened(&state, &hook.secret_enc)?;
    let data = json!({ "kind": kind });
    admin
        .log(&state, &id, None, "hook.secret_shown", data)
        .await;
    Ok(Json(json!({ "secret": secret })))
}

/// The old secret stops at once, so this is for one that leaked.
async fn rotate(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, kind)): Path<(String, String)>,
) -> Answer {
    find(&state, &id, &kind).await?;
    let secret = webhooks::new_secret();
    sqlx::query("UPDATE hooks SET secret_enc = $3 WHERE app_id = $1 AND kind = $2")
        .bind(&id)
        .bind(&kind)
        .bind(sealed(&state, &secret)?)
        .execute(&state.db)
        .await?;
    let data = json!({ "kind": kind });
    admin
        .log(&state, &id, None, "hook.secret_replaced", data)
        .await;
    Ok(Json(json!({ "secret": secret })))
}

/// Ask about someone made up, and show what came back.
async fn test(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, kind)): Path<(String, String)>,
) -> Answer {
    let hook = find(&state, &id, &kind).await?;
    let mut data = json!({
        "test": true,
        "method": "email_code",
        "email": "jane@example.com",
        "ip": "203.0.113.7",
        "user_agent": "Multivrs test",
    });
    let kind = kind_of(&kind)?;
    match kind {
        Kind::SignUp => data["name"] = json!("Jane Doe"),
        Kind::SignIn => data["user"] = json!({ "id": "user_test", "email": "jane@example.com" }),
    }
    Ok(Json(match hooks::call(&state, &hook, kind, data).await {
        Ok(reply) => json!({ "ok": true, "allow": reply.allow, "message": reply.message }),
        Err(problem) => json!({ "ok": false, "error": problem }),
    }))
}

// ------------------------------------------------------------ the log

#[derive(sqlx::FromRow, Serialize)]
struct SavedStream {
    url: String,
    enabled: bool,
    has_authorization: bool,
    last_sent_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    waiting: i64,
}

async fn stream(AxState(state): AxState<State>, _: Admin, Path(id): Path<String>) -> Answer {
    load(&state, &id).await?;
    let row: Option<SavedStream> = sqlx::query_as(
        "SELECT url, enabled, authorization_enc IS NOT NULL AS has_authorization, last_sent_at, last_error, \
         (SELECT count(*) FROM (SELECT 1 FROM audit_log l WHERE l.app_id = s.app_id AND l.id > s.sent_to \
            LIMIT 10000) w) AS waiting FROM log_streams s WHERE app_id = $1",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;
    Ok(Json(json!({ "stream": row })))
}

#[derive(Deserialize)]
struct SaveStream {
    url: String,
    #[serde(default = "yes")]
    enabled: bool,
    /// Left out, it stays as it is; empty, it's taken away.
    authorization: Option<String>,
    /// Send what's already in the log too, not just what happens from now on.
    #[serde(default)]
    from_start: bool,
}

async fn save_stream(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(body): Json<SaveStream>,
) -> Answer {
    load(&state, &id).await?;
    let url = address(&state, &body.url)?;
    let authorization = match body.authorization.as_deref().map(str::trim) {
        Some(value) if value.len() > 2000 || header::HeaderValue::from_str(value).is_err() => {
            return Err(bad(
                "invalid_authorization",
                "That authorization header has characters a header can't hold.",
            ));
        }
        Some("") | None => None,
        Some(value) => Some(sealed(&state, value)?),
    };
    let secret = webhooks::new_secret();
    let new: bool = sqlx::query_scalar(
        "INSERT INTO log_streams AS s (app_id, url, enabled, authorization_enc, secret_enc, sent_to) \
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN 0 ELSE \
            coalesce((SELECT max(id) FROM audit_log WHERE app_id = $1), 0) END) \
         ON CONFLICT (app_id) DO UPDATE SET url = EXCLUDED.url, enabled = EXCLUDED.enabled, \
         authorization_enc = CASE WHEN $7 THEN s.authorization_enc ELSE EXCLUDED.authorization_enc END, \
         sent_to = CASE WHEN $6 THEN 0 ELSE s.sent_to END, \
         failures = 0, last_error = NULL, next_attempt_at = now() RETURNING xmax = 0",
    )
    .bind(&id)
    .bind(&url)
    .bind(body.enabled)
    .bind(authorization)
    .bind(sealed(&state, &secret)?)
    .bind(body.from_start)
    .bind(body.authorization.is_none())
    .fetch_one(&state.db)
    .await?;
    let data = json!({ "url": url, "enabled": body.enabled });
    admin.log(&state, &id, None, "log_stream.saved", data).await;
    Ok(Json(json!({ "secret": new.then_some(secret) })))
}

async fn stop_stream(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let gone = sqlx::query("DELETE FROM log_streams WHERE app_id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    if gone.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    admin
        .log(&state, &id, None, "log_stream.removed", json!({}))
        .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn find_stream(state: &State, id: &str) -> ApiResult<Stream> {
    sqlx::query_as(
        "SELECT app_id, url, authorization_enc, secret_enc, sent_to FROM log_streams WHERE app_id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn stream_secret(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
) -> Answer {
    let stream = find_stream(&state, &id).await?;
    let secret = opened(&state, &stream.secret_enc)?;
    admin
        .log(&state, &id, None, "log_stream.secret_shown", json!({}))
        .await;
    Ok(Json(json!({ "secret": secret })))
}

async fn test_stream(AxState(state): AxState<State>, _: Admin, Path(id): Path<String>) -> Answer {
    let stream = find_stream(&state, &id).await?;
    let entry = Entry {
        id: 0,
        action: "test".into(),
        user_id: None,
        ip: None,
        user_agent: None,
        data: json!({ "message": "It works." }),
        at: Utc::now(),
    };
    Ok(Json(
        match log_stream::post(&state, &stream, &[entry]).await {
            Ok(()) => json!({ "ok": true }),
            Err(problem) => json!({ "ok": false, "error": problem }),
        },
    ))
}

const CSV_ROWS: i64 = 50_000;

#[derive(Deserialize)]
struct Since {
    since: Option<DateTime<Utc>>,
}

/// One value in a spreadsheet. A leading =, +, - or @ would run as a formula,
/// so those are kept as text.
fn cell(value: &str) -> String {
    let quote = if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        "'"
    } else {
        ""
    };
    format!("\"{quote}{}\"", value.replace('"', "\"\""))
}

/// The newest 50,000 entries, as a spreadsheet.
async fn csv(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Query(params): Query<Since>,
) -> ApiResult<Response> {
    load(&state, &id).await?;
    let entries: Vec<Entry> = sqlx::query_as(
        "SELECT id, action, user_id, ip, user_agent, data, at FROM audit_log \
         WHERE app_id = $1 AND ($2::timestamptz IS NULL OR at >= $2) ORDER BY id DESC LIMIT $3",
    )
    .bind(&id)
    .bind(params.since)
    .bind(CSV_ROWS)
    .fetch_all(&state.db)
    .await?;
    let mut sheet = String::from("time,action,user_id,ip,browser,details\r\n");
    for entry in entries {
        let row = [
            cell(&entry.at.to_rfc3339()),
            cell(&entry.action),
            cell(entry.user_id.as_deref().unwrap_or("")),
            cell(entry.ip.as_deref().unwrap_or("")),
            cell(entry.user_agent.as_deref().unwrap_or("")),
            cell(&entry.data.to_string()),
        ];
        sheet.push_str(&row.join(","));
        sheet.push_str("\r\n");
    }
    admin
        .log(&state, &id, None, "logs.downloaded", json!({}))
        .await;
    Ok(([(header::CONTENT_TYPE, "text/csv; charset=utf-8")], sheet).into_response())
}

async fn import_users(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(body): Json<import::Body>,
) -> Answer {
    let app = load(&state, &id).await?;
    let done = import::run(&state, &app, body).await?;
    let data = json!({ "created": done.created.len(), "skipped": done.skipped.len() });
    admin.log(&state, &id, None, "users.imported", data).await;
    Ok(Json(json!(done)))
}

#[cfg(test)]
mod tests {
    use super::cell;

    #[test]
    fn a_spreadsheet_never_runs_what_someone_typed() {
        assert_eq!(cell("=HYPERLINK(1)"), "\"'=HYPERLINK(1)\"");
        assert_eq!(cell("say \"hi\", ok"), "\"say \"\"hi\"\", ok\"");
    }
}
