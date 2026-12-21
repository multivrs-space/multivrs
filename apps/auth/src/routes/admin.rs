//! The admin API the Multivrs dashboard calls to create and configure Auth
//! apps. Protected by one platform token; never exposed to customers.

use axum::extract::{FromRequestParts, Path, Query, State as AxState};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::apps::{self, App, AppSettings, CreatedApp, Environment, NewApp};
use crate::error::{ApiError, ApiResult};
use crate::providers::{self, Provider};
use crate::{Client, State, audit, crypto, keys};

pub fn router() -> Router<State> {
    Router::new()
        .route("/admin/apps", get(list_apps).post(create_app))
        .route(
            "/admin/apps/{id}",
            get(get_app).patch(update_app).delete(delete_app),
        )
        .route(
            "/admin/apps/{id}/settings",
            put(put_settings).patch(patch_settings),
        )
        .route("/admin/apps/{id}/settings/copy", post(copy_settings))
        .route("/admin/apps/{id}/development", post(add_development))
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

/// The dashboard, acting for one of its people.
pub struct Admin {
    /// The dashboard's id for that person, for the audit log.
    pub actor: Option<String>,
}

impl Admin {
    /// Record a dashboard action. The person's id is kept, not their address.
    pub async fn log(
        &self,
        state: &State,
        app_id: &str,
        user_id: Option<&str>,
        action: &str,
        mut data: Value,
    ) {
        data["by"] = json!("dashboard");
        data["actor"] = json!(self.actor);
        let nobody = Client {
            ip: None,
            user_agent: None,
        };
        audit::log(&state.db, app_id, user_id, action, &nobody, data).await;
    }
}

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
            let actor = parts
                .headers
                .get("x-multivrs-actor")
                .and_then(|value| value.to_str().ok())
                .map(|value| value.chars().take(100).collect());
            Ok(Self { actor })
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
    project_id: Option<String>,
    #[serde(default)]
    settings: Option<AppSettings>,
}

fn name_ok(name: &str) -> ApiResult<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(ApiError::BadRequest(
            "invalid_name",
            "Give the app a name up to 100 characters.".into(),
        ));
    }
    Ok(name)
}

fn slug_taken() -> ApiError {
    ApiError::BadRequest("slug_taken", "That address is taken.".into())
}

/// Check settings before they are stored, including that a social method
/// turned on has credentials to work with.
async fn check_settings(
    state: &State,
    app: Option<&App>,
    settings: &mut AppSettings,
) -> ApiResult<()> {
    let (app_id, environment) = match app {
        Some(app) => (Some(app.id.as_str()), app.environment),
        None => (None, Environment::Production),
    };
    settings
        .check()
        .map_err(|(code, message)| ApiError::BadRequest(code, message))?;
    for provider in Provider::ALL {
        let on = match provider {
            Provider::Google => settings.methods.google,
            Provider::GitHub => settings.methods.github,
        };
        if on && providers::source(state, app_id, environment, provider).await? == "none" {
            return Err(ApiError::BadRequest(
                "provider_not_set_up",
                format!("Add {} credentials before turning it on.", provider.label()),
            ));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Owner {
    owner: String,
}

#[derive(sqlx::FromRow, Serialize)]
struct AppSummary {
    id: String,
    slug: String,
    name: String,
    project_id: Option<String>,
    created_at: DateTime<Utc>,
    users: i64,
    /// Its development environment, if it has one.
    development_id: Option<String>,
    development_users: i64,
}

async fn list_apps(
    AxState(state): AxState<State>,
    _: Admin,
    Query(Owner { owner }): Query<Owner>,
) -> ApiResult<Json<Value>> {
    let rows: Vec<AppSummary> = sqlx::query_as(
        "SELECT a.id, a.slug, a.name, a.project_id, a.created_at, \
         (SELECT count(*) FROM users u WHERE u.app_id = a.id) AS users, \
         d.id AS development_id, \
         (SELECT count(*) FROM users u WHERE u.app_id = d.id) AS development_users \
         FROM apps a LEFT JOIN apps d ON d.production_id = a.id \
         WHERE a.owner_account = $1 AND a.production_id IS NULL ORDER BY a.created_at DESC",
    )
    .bind(&owner)
    .fetch_all(&state.db)
    .await?;
    let data: Vec<Value> = rows
        .iter()
        .map(|row| {
            let mut value = json!(row);
            value["issuer"] = json!(state.config.app_origin(&row.slug));
            value
        })
        .collect();
    Ok(Json(json!({ "data": data })))
}

async fn create_app(
    AxState(state): AxState<State>,
    admin: Admin,
    Json(body): Json<CreateApp>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let slug = body.slug.trim().to_ascii_lowercase();
    if !apps::valid_slug(&slug) {
        return Err(ApiError::BadRequest(
            "invalid_slug",
            "Use 3 to 40 lowercase letters, digits and hyphens. A few names are reserved.".into(),
        ));
    }
    let name = name_ok(&body.name)?;
    let owner = body.owner_account.trim();
    if owner.is_empty() {
        return Err(ApiError::BadRequest(
            "invalid_owner",
            "An app needs an owner.".into(),
        ));
    }
    let mut settings = body.settings.unwrap_or_default();
    check_settings(&state, None, &mut settings).await?;
    if apps::by_slug(&state.db, &slug).await?.is_some() {
        return Err(slug_taken());
    }
    let development_slug = free_development_slug(&state, &slug).await?;
    let new = NewApp {
        name,
        slug: &slug,
        owner_account: owner,
        project_id: body.project_id.as_deref(),
        production_id: None,
        settings,
    };
    let key = &state.config.encryption_key;
    let made: anyhow::Result<(CreatedApp, CreatedApp)> = async {
        let mut tx = state.db.begin().await?;
        let development_settings = for_development(&state, &new.settings);
        let production = apps::create(&mut tx, key, new).await?;
        let development = apps::create(
            &mut tx,
            key,
            development_of(&production.app, &development_slug, development_settings),
        )
        .await?;
        tx.commit().await?;
        Ok((production, development))
    }
    .await;
    let (production, development) = made.map_err(address_taken)?;
    for app in [&production.app, &development.app] {
        admin
            .log(&state, &app.id, None, "app.created", json!({}))
            .await;
    }
    let mut body = created(&state, &production);
    body["development"] = created(&state, &development);
    Ok((StatusCode::CREATED, Json(body)))
}

/// Two people picking the same address at the same moment.
fn address_taken(error: anyhow::Error) -> ApiError {
    let taken = error
        .downcast_ref::<sqlx::Error>()
        .and_then(|error| error.as_database_error())
        .is_some_and(|error| error.is_unique_violation());
    if taken { slug_taken() } else { error.into() }
}

/// What a new environment's keys are, said once.
fn created(state: &State, made: &CreatedApp) -> Value {
    json!({
        "app": made.app,
        "issuer": state.config.app_origin(&made.app.slug),
        "client_id": made.app.id,
        "publishable_key": made.publishable_key,
        "secret_key": made.secret_key,
    })
}

fn development_of<'a>(production: &'a App, slug: &'a str, settings: AppSettings) -> NewApp<'a> {
    NewApp {
        name: &production.name,
        slug,
        owner_account: &production.owner_account,
        project_id: production.project_id.as_deref(),
        production_id: Some(&production.id),
        settings,
    }
}

/// `acme-dev`, or with a few more characters when someone has that.
async fn free_development_slug(state: &State, slug: &str) -> ApiResult<String> {
    let plain = format!("{slug}-dev");
    if apps::by_slug(&state.db, &plain).await?.is_none() {
        return Ok(plain);
    }
    let more = crypto::new_id("x");
    Ok(format!("{plain}-{}", &more[more.len() - 6..]))
}

/// Production's settings, minus its own addresses, and with Google and
/// GitHub on wherever our credentials make them work at once.
fn for_development(state: &State, production: &AppSettings) -> AppSettings {
    let mut settings = production.clone();
    settings.allowed_redirect_urls.clear();
    let works = |provider| providers::shared(state, Environment::Development, provider).is_some();
    settings.methods.google = works(Provider::Google);
    settings.methods.github = works(Provider::GitHub);
    // An app with only Google or GitHub still needs a way in.
    if settings.clone().check().is_err() {
        settings.methods.email_code = true;
    }
    settings
}

/// Give an app made before environments, or whose development one was
/// deleted, a fresh one.
async fn add_development(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let production = load(&state, &id).await?;
    let exists = || {
        ApiError::BadRequest(
            "environment_exists",
            "This app already has a development environment.".into(),
        )
    };
    if production.is_development() || apps::sibling(&state.db, &production).await?.is_some() {
        return Err(exists());
    }
    let slug = free_development_slug(&state, &production.slug).await?;
    let settings = for_development(&state, &production.settings);
    let mut tx = state.db.begin().await?;
    let made = apps::create(
        &mut tx,
        &state.config.encryption_key,
        development_of(&production, &slug, settings),
    )
    .await
    .map_err(address_taken)?;
    tx.commit().await?;
    admin
        .log(&state, &made.app.id, None, "app.created", json!({}))
        .await;
    Ok((StatusCode::CREATED, Json(created(&state, &made))))
}

/// Put one environment's settings on the other. Redirect URLs stay, since
/// each side has its own, and so does Google or GitHub where the other side
/// has no credentials for it.
async fn copy_settings(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let from = load(&state, &id).await?;
    let to = apps::sibling(&state.db, &from)
        .await?
        .ok_or(ApiError::NotFound)?;
    let mut settings = from.settings.0.clone();
    settings.allowed_redirect_urls = to.settings.allowed_redirect_urls.clone();
    settings.branding.hide_badge = to.settings.branding.hide_badge;
    settings.limits = to.settings.limits.clone();
    let mut skipped = Vec::new();
    for provider in Provider::ALL {
        let ready =
            providers::source(&state, Some(&to.id), to.environment, provider).await? != "none";
        let method = match provider {
            Provider::Google => &mut settings.methods.google,
            Provider::GitHub => &mut settings.methods.github,
        };
        if *method && !ready {
            *method = false;
            skipped.push(provider.as_str());
        }
    }
    check_settings(&state, Some(&to), &mut settings).await?;
    apps::update_settings(&state.db, &to.id, &settings).await?;
    admin
        .log(
            &state,
            &to.id,
            None,
            "settings.copied",
            json!({ "from": from.environment }),
        )
        .await;
    Ok(Json(json!({ "skipped": skipped })))
}

pub(super) async fn load(state: &State, id: &str) -> ApiResult<apps::App> {
    apps::by_id(&state.db, id).await?.ok_or(ApiError::NotFound)
}

async fn get_app(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let app = load(&state, &id).await?;
    let mut social = serde_json::Map::new();
    for provider in Provider::ALL {
        social.insert(
            provider.as_str().into(),
            json!({
                // "own", "shared" (Multivrs's development credentials) or "none".
                "source": providers::source(&state, Some(&id), app.environment, provider).await?,
                "client_id": providers::own_client_id(&state, &id, provider).await?,
                // What the developer pastes at the provider.
                "callback_url": providers::own_callback(&state, &app.slug, provider),
            }),
        );
    }
    let sibling = apps::sibling(&state.db, &app).await?;
    Ok(Json(json!({
        "app": app,
        "issuer": state.config.app_origin(&app.slug),
        "providers": social,
        // The other environment's id, if there is one.
        "sibling_id": sibling.map(|app| app.id),
    })))
}

#[derive(Deserialize)]
struct UpdateApp {
    name: Option<String>,
    /// Left out: unchanged. Null: not linked to a project.
    #[serde(default, deserialize_with = "present")]
    project_id: Option<Option<String>>,
}

/// Tell `null` apart from a field that was left out.
fn present<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

async fn update_app(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(body): Json<UpdateApp>,
) -> ApiResult<StatusCode> {
    let app = load(&state, &id).await?;
    let name = match &body.name {
        Some(name) => name_ok(name)?,
        None => &app.name,
    };
    let project_id = body.project_id.unwrap_or_else(|| app.project_id.clone());
    // Both environments are one app to people, so they share these.
    let production = app.production_id.as_ref().unwrap_or(&app.id);
    sqlx::query(
        "UPDATE apps SET name = $2, project_id = $3, updated_at = now() \
         WHERE id = $1 OR production_id = $1",
    )
    .bind(production)
    .bind(name)
    .bind(&project_id)
    .execute(&state.db)
    .await?;
    admin.log(&state, &id, None, "app.updated", json!({})).await;
    Ok(StatusCode::NO_CONTENT)
}

/// Everything goes with it: users, sessions, keys and logs. Production takes
/// its development environment along; development goes alone.
async fn delete_app(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let done = sqlx::query("DELETE FROM apps WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if done == 0 {
        return Err(ApiError::NotFound);
    }
    tracing::info!(app = id, actor = ?admin.actor, "app deleted");
    Ok(StatusCode::NO_CONTENT)
}

async fn put_settings(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(mut settings): Json<AppSettings>,
) -> ApiResult<Json<Value>> {
    let app = load(&state, &id).await?;
    check_settings(&state, Some(&app), &mut settings).await?;
    apps::update_settings(&state.db, &id, &settings).await?;
    admin
        .log(&state, &id, None, "settings.updated", json!({}))
        .await;
    Ok(Json(json!({ "settings": settings })))
}

/// Merge `patch` into `target`: objects field by field, anything else whole.
fn merge(target: &mut Value, patch: Value) {
    match (target, patch) {
        (Value::Object(target), Value::Object(patch)) => {
            for (key, value) in patch {
                merge(target.entry(key).or_insert(Value::Null), value);
            }
        }
        (target, patch) => *target = patch,
    }
}

/// Change only the fields sent. The row is locked while merging, so two
/// people saving different cards both keep their change.
async fn patch_settings(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(patch): Json<Value>,
) -> ApiResult<Json<Value>> {
    let Value::Object(fields) = &patch else {
        return Err(ApiError::BadRequest(
            "invalid_settings",
            "Send an object of settings.".into(),
        ));
    };
    let changed: Vec<String> = fields.keys().cloned().collect();
    let app = load(&state, &id).await?;
    let mut tx = state.db.begin().await?;
    let row: Option<(sqlx::types::Json<AppSettings>,)> =
        sqlx::query_as("SELECT settings FROM apps WHERE id = $1 FOR UPDATE")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((current,)) = row else {
        return Err(ApiError::NotFound);
    };
    let mut merged = serde_json::to_value(&current.0).map_err(anyhow::Error::from)?;
    merge(&mut merged, patch);
    let mut settings: AppSettings = serde_json::from_value(merged)
        .map_err(|error| ApiError::BadRequest("invalid_settings", error.to_string()))?;
    check_settings(&state, Some(&app), &mut settings).await?;
    sqlx::query("UPDATE apps SET settings = $2, updated_at = now() WHERE id = $1")
        .bind(&id)
        .bind(sqlx::types::Json(&settings))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    admin
        .log(
            &state,
            &id,
            None,
            "settings.updated",
            json!({ "changed": changed }),
        )
        .await;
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
    admin: Admin,
    Path(id): Path<String>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let app = load(&state, &id).await?;
    let mut tx = state.db.begin().await?;
    let key = apps::insert_key(&mut tx, &id, app.environment, "secret").await?;
    tx.commit().await?;
    let hint = &key[key.len() - 4..];
    admin
        .log(&state, &id, None, "key.created", json!({ "hint": hint }))
        .await;
    Ok((StatusCode::CREATED, Json(json!({ "secret_key": key }))))
}

async fn revoke_key(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, key_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let hint: Option<(String,)> = sqlx::query_as(
        "UPDATE app_keys SET revoked_at = now() WHERE app_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING hint",
    )
    .bind(&id)
    .bind(&key_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((hint,)) = hint else {
        return Err(ApiError::NotFound);
    };
    admin
        .log(&state, &id, None, "key.revoked", json!({ "hint": hint }))
        .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn rotate_signing_key(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let kid = keys::rotate(&state.db, &id, &state.config.encryption_key).await?;
    admin
        .log(&state, &id, None, "signing_key.rotated", json!({}))
        .await;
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
    admin: Admin,
    Path((id, name)): Path<(String, String)>,
    Json(body): Json<ProviderBody>,
) -> ApiResult<StatusCode> {
    load(&state, &id).await?;
    let provider = provider(&name)?;
    if body.client_id.trim().is_empty() || body.client_secret.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "invalid_credentials",
            "Enter both the client ID and the client secret.".into(),
        ));
    }
    providers::save_credentials(&state, &id, provider, &body.client_id, &body.client_secret)
        .await?;
    admin
        .log(
            &state,
            &id,
            None,
            "provider.saved",
            json!({ "provider": provider.as_str() }),
        )
        .await;
    Ok(StatusCode::NO_CONTENT)
}

/// Forget an app's own credentials. With no shared ones to fall back to, the
/// method is turned off too, so people never meet a button that fails.
async fn delete_provider(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, name)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let provider = provider(&name)?;
    let app = load(&state, &id).await?;
    let mut settings = app.settings.0;
    if providers::shared(&state, app.environment, provider).is_none() {
        match provider {
            Provider::Google => settings.methods.google = false,
            Provider::GitHub => settings.methods.github = false,
        }
        settings
            .check()
            .map_err(|(code, message)| ApiError::BadRequest(code, message))?;
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM app_oauth_providers WHERE app_id = $1 AND provider = $2")
        .bind(&id)
        .bind(provider.as_str())
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE apps SET settings = jsonb_set(settings, '{methods}', $2), updated_at = now() WHERE id = $1")
        .bind(&id)
        .bind(json!(settings.methods))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    admin
        .log(
            &state,
            &id,
            None,
            "provider.removed",
            json!({ "provider": provider.as_str() }),
        )
        .await;
    Ok(StatusCode::NO_CONTENT)
}
