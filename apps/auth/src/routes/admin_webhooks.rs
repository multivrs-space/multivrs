//! Webhook endpoints, as the dashboard manages them.

use axum::extract::{Path, State as AxState};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::admin::{Admin, load};
use crate::error::{ApiError, ApiResult};
use crate::webhooks::{self, EVENTS};
use crate::{State, crypto, outside};

const MOST: i64 = 10;

pub fn router() -> Router<State> {
    Router::new()
        .route("/admin/apps/{id}/webhooks", get(list).post(create))
        .route(
            "/admin/apps/{id}/webhooks/{endpoint}",
            patch(update).delete(remove),
        )
        .route(
            "/admin/apps/{id}/webhooks/{endpoint}/secret",
            get(secret).post(rotate),
        )
        .route("/admin/apps/{id}/webhooks/{endpoint}/test", post(test))
        .route(
            "/admin/apps/{id}/webhooks/{endpoint}/deliveries",
            get(deliveries),
        )
        .route(
            "/admin/apps/{id}/webhooks/{endpoint}/deliveries/{delivery}/resend",
            post(resend),
        )
}

#[derive(sqlx::FromRow, Serialize)]
struct Endpoint {
    id: String,
    url: String,
    events: Vec<String>,
    enabled: bool,
    created_at: DateTime<Utc>,
    /// Of the last day's finished tries, how many never arrived.
    failing: i64,
}

fn problem(code: &'static str, message: &str) -> ApiError {
    ApiError::BadRequest(code, message.into())
}

fn url_ok(state: &State, url: &str) -> ApiResult<()> {
    outside::url_ok(url, state.config.allow_local_urls)
        .then_some(())
        .ok_or_else(|| {
            problem(
                "invalid_url",
                "Use a public https address, such as https://example.com/api/webhooks.",
            )
        })
}

fn events_ok(events: &[String]) -> ApiResult<()> {
    events
        .iter()
        .all(|event| EVENTS.contains(&event.as_str()))
        .then_some(())
        .ok_or_else(|| problem("unknown_event", "One of those events doesn't exist."))
}

async fn list(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let rows: Vec<Endpoint> = sqlx::query_as(
        "SELECT e.id, e.url, e.events, e.enabled, e.created_at, \
         (SELECT count(*) FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.attempts > 0 \
          AND d.delivered_at IS NULL AND d.last_attempt_at > now() - interval '1 day' \
          AND (d.last_status IS NOT NULL OR d.last_error IS NOT NULL)) AS failing \
         FROM webhook_endpoints e WHERE e.app_id = $1 ORDER BY e.created_at",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": rows, "events": EVENTS })))
}

#[derive(Deserialize)]
struct Create {
    url: String,
    #[serde(default)]
    events: Vec<String>,
}

async fn create(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(body): Json<Create>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    load(&state, &id).await?;
    let url = body.url.trim();
    url_ok(&state, url)?;
    events_ok(&body.events)?;
    let secret = webhooks::new_secret();
    let endpoint = crypto::new_id("wh");
    let made = sqlx::query(
        "INSERT INTO webhook_endpoints (id, app_id, url, events, secret_enc) \
         SELECT $1, $2, $3, $4, $5 WHERE (SELECT count(*) FROM webhook_endpoints WHERE app_id = $2) < $6",
    )
    .bind(&endpoint)
    .bind(&id)
    .bind(url)
    .bind(&body.events)
    .bind(crypto::encrypt(&state.config.encryption_key, secret.as_bytes())?)
    .bind(MOST)
    .execute(&state.db)
    .await?;
    if made.rows_affected() == 0 {
        return Err(problem(
            "too_many_webhooks",
            "An app can have up to 10 webhooks.",
        ));
    }
    admin
        .log(&state, &id, None, "webhook.added", json!({ "url": url }))
        .await;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": endpoint, "secret": secret })),
    ))
}

#[derive(Deserialize)]
struct Update {
    url: Option<String>,
    events: Option<Vec<String>>,
    enabled: Option<bool>,
}

async fn update(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, endpoint)): Path<(String, String)>,
    Json(body): Json<Update>,
) -> ApiResult<StatusCode> {
    let url = body.url.as_deref().map(str::trim);
    if let Some(url) = url {
        url_ok(&state, url)?;
    }
    if let Some(events) = &body.events {
        events_ok(events)?;
    }
    let saved: Option<(String,)> = sqlx::query_as(
        "UPDATE webhook_endpoints SET url = coalesce($3, url), events = coalesce($4, events), \
         enabled = coalesce($5, enabled) WHERE app_id = $1 AND id = $2 RETURNING url",
    )
    .bind(&id)
    .bind(&endpoint)
    .bind(url)
    .bind(&body.events)
    .bind(body.enabled)
    .fetch_optional(&state.db)
    .await?;
    let (url,) = saved.ok_or(ApiError::NotFound)?;
    admin
        .log(&state, &id, None, "webhook.updated", json!({ "url": url }))
        .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, endpoint)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let gone: Option<(String,)> =
        sqlx::query_as("DELETE FROM webhook_endpoints WHERE app_id = $1 AND id = $2 RETURNING url")
            .bind(&id)
            .bind(&endpoint)
            .fetch_optional(&state.db)
            .await?;
    let (url,) = gone.ok_or(ApiError::NotFound)?;
    admin
        .log(&state, &id, None, "webhook.removed", json!({ "url": url }))
        .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn secret(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, endpoint)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let sealed: Option<(Vec<u8>, String)> = sqlx::query_as(
        "SELECT secret_enc, url FROM webhook_endpoints WHERE app_id = $1 AND id = $2",
    )
    .bind(&id)
    .bind(&endpoint)
    .fetch_optional(&state.db)
    .await?;
    let (sealed, url) = sealed.ok_or(ApiError::NotFound)?;
    let secret = crypto::decrypt(&state.config.encryption_key, &sealed)?;
    admin
        .log(
            &state,
            &id,
            None,
            "webhook.secret_shown",
            json!({ "url": url }),
        )
        .await;
    Ok(Json(
        json!({ "secret": String::from_utf8(secret).map_err(anyhow::Error::from)? }),
    ))
}

/// The old secret stops at once, so this is for one that leaked.
async fn rotate(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, endpoint)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let secret = webhooks::new_secret();
    let saved: Option<(String,)> = sqlx::query_as(
        "UPDATE webhook_endpoints SET secret_enc = $3 WHERE app_id = $1 AND id = $2 RETURNING url",
    )
    .bind(&id)
    .bind(&endpoint)
    .bind(crypto::encrypt(
        &state.config.encryption_key,
        secret.as_bytes(),
    )?)
    .fetch_optional(&state.db)
    .await?;
    let (url,) = saved.ok_or(ApiError::NotFound)?;
    admin
        .log(
            &state,
            &id,
            None,
            "webhook.secret_replaced",
            json!({ "url": url }),
        )
        .await;
    Ok(Json(json!({ "secret": secret })))
}

/// Send a made-up event, so they can see it arrive.
async fn test(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, endpoint)): Path<(String, String)>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let made: Option<(String,)> = sqlx::query_as(
        "INSERT INTO webhook_deliveries (endpoint_id, event, data) \
         SELECT id, 'test', $3 FROM webhook_endpoints WHERE app_id = $1 AND id = $2 AND enabled RETURNING id",
    )
    .bind(&id)
    .bind(&endpoint)
    .bind(json!({ "message": "It works." }))
    .fetch_optional(&state.db)
    .await?;
    let (delivery,) = made.ok_or_else(|| problem("webhook_off", "Turn this webhook on first."))?;
    Ok((StatusCode::CREATED, Json(json!({ "id": delivery }))))
}

#[derive(sqlx::FromRow, Serialize)]
struct Delivery {
    id: String,
    event: String,
    data: Value,
    created_at: DateTime<Utc>,
    attempts: i32,
    next_attempt_at: Option<DateTime<Utc>>,
    delivered_at: Option<DateTime<Utc>>,
    last_status: Option<i32>,
    last_error: Option<String>,
}

async fn deliveries(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, endpoint)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let rows: Vec<Delivery> = sqlx::query_as(
        "SELECT d.id, d.event, d.data, d.created_at, d.attempts, d.next_attempt_at, d.delivered_at, \
         d.last_status, d.last_error FROM webhook_deliveries d \
         JOIN webhook_endpoints e ON e.id = d.endpoint_id \
         WHERE e.app_id = $1 AND e.id = $2 ORDER BY d.created_at DESC LIMIT 50",
    )
    .bind(&id)
    .bind(&endpoint)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": rows })))
}

/// Try once more now, with the same id, so a receiver can spot repeats.
async fn resend(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, endpoint, delivery)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    let done = sqlx::query(
        "UPDATE webhook_deliveries d SET next_attempt_at = now(), attempts = 0, delivered_at = NULL \
         FROM webhook_endpoints e WHERE e.id = d.endpoint_id AND e.app_id = $1 AND e.id = $2 AND d.id = $3",
    )
    .bind(&id)
    .bind(&endpoint)
    .bind(&delivery)
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::ACCEPTED)
}
