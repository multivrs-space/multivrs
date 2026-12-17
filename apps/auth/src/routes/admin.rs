//! The admin API the Multivrs dashboard calls to create and configure Auth
//! apps. Protected by one platform token; never exposed to customers.

use axum::extract::{FromRequestParts, Path, State as AxState};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::apps::{self, AppSettings};
use crate::error::{ApiError, ApiResult};
use crate::providers::{self, Provider};
use crate::{State, crypto, keys};

pub fn router() -> Router<State> {
    Router::new()
        .route("/admin/apps", post(create_app))
        .route("/admin/apps/{id}", get(get_app))
        .route("/admin/apps/{id}/settings", put(put_settings))
        .route("/admin/apps/{id}/keys", get(list_keys))
        .route("/admin/apps/{id}/keys/secret", post(new_secret_key))
        .route("/admin/apps/{id}/keys/{key_id}/revoke", post(revoke_key))
        .route(
            "/admin/apps/{id}/signing-keys/rotate",
            post(rotate_signing_key),
        )
        .route(
            "/admin/apps/{id}/providers/{provider}",
            put(put_provider).delete(delete_provider),
        )
}

pub struct Admin;

impl FromRequestParts<State> for Admin {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;
        if crypto::equal(token.trim().as_bytes(), state.config.admin_token.as_bytes()) {
            Ok(Self)
        } else {
            Err(ApiError::Unauthorized)
        }
    }
}

#[derive(Deserialize)]
struct CreateApp {
    name: String,
    slug: String,
    owner_account: String,
    #[serde(default)]
    settings: Option<AppSettings>,
}

async fn create_app(
    AxState(state): AxState<State>,
    _: Admin,
    Json(body): Json<CreateApp>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let slug = body.slug.trim().to_ascii_lowercase();
    if !apps::valid_slug(&slug) {
        return Err(ApiError::BadRequest(
            "invalid_slug",
            "Use 3 to 40 lowercase letters, digits and hyphens.".into(),
        ));
    }
    if body.name.trim().is_empty() || body.name.len() > 100 {
        return Err(ApiError::BadRequest(
            "invalid_name",
            "Give the app a name up to 100 characters.".into(),
        ));
    }
    if apps::by_slug(&state.db, &slug).await?.is_some() {
        return Err(ApiError::BadRequest(
            "slug_taken",
            "That address is taken.".into(),
        ));
    }
    let created = apps::create(
        &state.db,
        &state.config.encryption_key,
        body.name.trim(),
        &slug,
        body.owner_account.trim(),
        body.settings.unwrap_or_default(),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "app": created.app,
            "issuer": state.config.app_origin(&slug),
            "client_id": created.app.id,
            "publishable_key": created.publishable_key,
            "secret_key": created.secret_key,
        })),
    ))
}

async fn load(state: &State, id: &str) -> ApiResult<apps::App> {
    apps::by_id(&state.db, id).await?.ok_or(ApiError::NotFound)
}

async fn get_app(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let app = load(&state, &id).await?;
    Ok(Json(
        json!({ "app": app, "issuer": state.config.app_origin(&app.slug) }),
    ))
}

async fn put_settings(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
    Json(settings): Json<AppSettings>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    for url in &settings.allowed_redirect_urls {
        let ok = url::Url::parse(url).is_ok_and(|parsed| {
            parsed.scheme() == "https"
                || (parsed.scheme() == "http"
                    && matches!(parsed.host_str(), Some("localhost" | "127.0.0.1")))
                || !matches!(
                    parsed.scheme(),
                    "http" | "https" | "javascript" | "data" | "file"
                )
        }) && !url.contains('#');
        if !ok {
            return Err(ApiError::BadRequest(
                "invalid_redirect_url",
                format!(
                    "{url} is not allowed. Use https, localhost, or an app scheme, without a fragment."
                ),
            ));
        }
    }
    apps::update_settings(&state.db, &id, &settings).await?;
    Ok(Json(json!({ "settings": settings })))
}

#[derive(sqlx::FromRow, Serialize)]
struct KeyRow {
    id: String,
    kind: String,
    hint: String,
    created_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
}

async fn list_keys(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let rows: Vec<KeyRow> =
        sqlx::query_as("SELECT id, kind, hint, created_at, revoked_at FROM app_keys WHERE app_id = $1 ORDER BY created_at")
            .bind(&id)
            .fetch_all(&state.db)
            .await?;
    Ok(Json(json!({ "data": rows })))
}

/// A new secret key alongside the old ones, so servers can switch over
/// before the old key is revoked.
async fn new_secret_key(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    load(&state, &id).await?;
    let mut tx = state.db.begin().await?;
    let key = apps::insert_key(&mut tx, &id, "secret").await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "secret_key": key }))))
}

async fn revoke_key(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, key_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let done = sqlx::query("UPDATE app_keys SET revoked_at = now() WHERE app_id = $1 AND id = $2 AND revoked_at IS NULL")
        .bind(&id)
        .bind(&key_id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if done == 0 {
        Err(ApiError::NotFound)
    } else {
        Ok(StatusCode::NO_CONTENT)
    }
}

async fn rotate_signing_key(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let kid = keys::rotate(&state.db, &id, &state.config.encryption_key).await?;
    Ok(Json(json!({ "current_kid": kid })))
}

#[derive(Deserialize)]
struct ProviderBody {
    client_id: String,
    client_secret: String,
}

fn provider(name: &str) -> ApiResult<Provider> {
    Provider::parse(name).ok_or_else(|| {
        ApiError::BadRequest("unknown_provider", format!("{name} is not supported yet."))
    })
}

async fn put_provider(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, name)): Path<(String, String)>,
    Json(body): Json<ProviderBody>,
) -> ApiResult<StatusCode> {
    load(&state, &id).await?;
    providers::save_credentials(
        &state,
        &id,
        provider(&name)?,
        &body.client_id,
        &body.client_secret,
    )
    .await
    .map_err(|error| ApiError::BadRequest("invalid_credentials", error.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_provider(
    AxState(state): AxState<State>,
    _: Admin,
    Path((id, name)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let provider = provider(&name)?;
    sqlx::query("DELETE FROM app_oauth_providers WHERE app_id = $1 AND provider = $2")
        .bind(&id)
        .bind(provider.as_str())
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
