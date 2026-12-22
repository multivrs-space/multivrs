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

use crate::apps::{self, App, AppSettings, CreatedApp, CustomProvider, Environment, NewApp};
use crate::error::{ApiError, ApiResult};
use crate::providers::{self, Provider};
use crate::{Client, State, audit, crypto, keys, outside};

pub fn router() -> Router<State> {
    Router::new()
        .route("/admin/words", get(words))
        .route("/admin/apps/{id}/domain", axum::routing::put(set_domain))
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
    // Our server calls these, so they can't point at our own network.
    if !settings.custom_providers.iter().all(|custom| {
        [&custom.token_url, &custom.userinfo_url]
            .into_iter()
            .all(|url| outside::url_ok(url, state.config.allow_local_urls))
    }) {
        return Err(ApiError::BadRequest(
            "invalid_provider",
            "Use public https addresses for the provider.".into(),
        ));
    }
    let saved = match app_id {
        Some(id) => providers::saved(state, id).await?,
        None => Default::default(),
    };
    for provider in Provider::on(settings) {
        if !saved.contains_key(provider.id())
            && providers::shared(state, environment, &provider).is_none()
        {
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
    #[serde(skip)]
    domain: Option<String>,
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
        "SELECT a.id, a.slug, a.name, CASE WHEN a.domain_active THEN a.domain END AS domain, a.project_id, a.created_at, \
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
            value["issuer"] = json!(match &row.domain {
                Some(domain) => state.config.origin_at(domain),
                None => state.config.app_origin(&row.slug),
            });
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
        "issuer": made.app.origin(&state.config),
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
    settings.pages = Default::default();
    for provider in Provider::all(production) {
        let works = providers::shared(state, Environment::Development, &provider).is_some();
        settings.methods.set(provider.id(), works);
    }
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
    settings.pages = to.settings.pages.clone();
    settings.branding.hide_badge = to.settings.branding.hide_badge;
    settings.limits = to.settings.limits.clone();
    let saved = providers::saved(&state, &to.id).await?;
    let mut skipped = Vec::new();
    for provider in Provider::on(&from.settings) {
        let id = provider.id();
        if !saved.contains_key(id) && providers::shared(&state, to.environment, &provider).is_none()
        {
            settings.methods.set(id, false);
            skipped.push(id.to_string());
        }
    }
    // The other side's own providers stay, with the people who use them.
    for custom in &to.settings.custom_providers {
        if !settings.custom_providers.iter().any(|c| c.id == custom.id) {
            settings.custom_providers.push(custom.clone());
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
    let saved = providers::saved(&state, &id).await?;
    let mut social = serde_json::Map::new();
    let mut order = Vec::new();
    for provider in Provider::all(&app.settings) {
        let own = saved.get(provider.id());
        let mut value = provider.describe();
        // "own", "shared" (Multivrs's development credentials) or "none".
        value["source"] = json!(if own.is_some() {
            "own"
        } else if providers::shared(&state, app.environment, &provider).is_some() {
            "shared"
        } else {
            "none"
        });
        value["client_id"] = json!(own.map(|(client_id, _)| client_id));
        value["options"] = json!(own.map(|(_, options)| options));
        // What else its form asks for.
        value["needs"] = json!(providers::option_names(provider.id()));
        // What the developer pastes at the provider.
        value["callback_url"] = json!(providers::own_callback(&state, &app, &provider));
        order.push(provider.id().to_string());
        social.insert(provider.id().into(), value);
    }
    let sibling = apps::sibling(&state.db, &app).await?;
    Ok(Json(json!({
        "app": app,
        "issuer": app.origin(&state.config),
        "providers": social,
        "provider_order": order,
        // The other environment's id, if there is one.
        "sibling_id": sibling.map(|app| app.id),
    })))
}

async fn words(_: Admin) -> Json<Value> {
    Json(json!({ "words": crate::words::ours() }))
}

#[derive(Deserialize)]
struct SetDomain {
    /// Null to go back to the address it started with.
    domain: Option<String>,
    /// Once the domain leads here with a certificate.
    #[serde(default)]
    active: bool,
}

/// `login.example.com`, never one of ours.
fn domain_ok(config: &crate::config::Config, domain: &str) -> bool {
    let labels: Vec<&str> = domain.split('.').collect();
    domain.len() <= 253
        && labels.len() >= 2
        && labels.iter().all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        && labels
            .last()
            .is_some_and(|last| last.parse::<u8>().is_err())
        && !config
            .base_domains()
            .any(|base| domain == base || domain.ends_with(&format!(".{base}")))
}

/// The dashboard proves who owns a domain before it saves one here.
async fn set_domain(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(body): Json<SetDomain>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let domain = body
        .domain
        .map(|domain| domain.trim().trim_end_matches('.').to_ascii_lowercase());
    if domain
        .as_deref()
        .is_some_and(|domain| !domain_ok(&state.config, domain))
    {
        return Err(ApiError::BadRequest(
            "invalid_domain",
            "Enter a domain of yours, such as login.example.com.".into(),
        ));
    }
    let active = body.active && domain.is_some();
    let saved = sqlx::query("UPDATE apps SET domain = $2, domain_active = $3 WHERE id = $1")
        .bind(&id)
        .bind(&domain)
        .bind(active)
        .execute(&state.db)
        .await;
    if let Err(error) = saved {
        let taken = error
            .as_database_error()
            .is_some_and(|error| error.is_unique_violation());
        if taken {
            return Err(ApiError::BadRequest(
                "domain_taken",
                "Another app already uses that domain.".into(),
            ));
        }
        return Err(error.into());
    }
    let data = json!({ "domain": domain, "active": active });
    admin.log(&state, &id, None, "domain.changed", data).await;
    let app = load(&state, &id).await?;
    Ok(Json(json!({
        "domain": app.domain,
        "active": app.domain_active,
        "issuer": app.origin(&state.config),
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
    for (key, value) in fields.clone() {
        // Lists of the app's own making: what's left out is taken away.
        if ["wording", "claims", "emails"].contains(&key.as_str()) {
            merged[key] = value;
        } else {
            merge(&mut merged[&key], value);
        }
    }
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
    /// Left out: the one already saved stays.
    client_secret: Option<String>,
    #[serde(default)]
    options: providers::Options,
    /// What a provider of the developer's own is; its id is the one in the path.
    custom: Option<CustomProvider>,
}

fn unknown_provider(name: &str) -> ApiError {
    ApiError::BadRequest("unknown_provider", format!("{name} is not supported yet."))
}

/// Fill in what an issuer publishes about itself.
async fn complete(state: &State, custom: &mut CustomProvider) -> ApiResult<()> {
    let bad = |message: &str| ApiError::BadRequest("invalid_provider", message.into());
    custom.name = custom.name.trim().to_string();
    let Some(issuer) = custom
        .issuer
        .as_deref()
        .map(str::trim)
        .filter(|i| !i.is_empty())
    else {
        custom.issuer = None;
        return Ok(());
    };
    if !outside::url_ok(issuer, state.config.allow_local_urls) {
        return Err(bad("Use a public https address for the issuer."));
    }
    let found = providers::discover(state, issuer).await.map_err(|error| {
        tracing::info!(?error, "provider discovery");
        bad("We couldn't read that issuer's settings. Check the address, or enter its addresses yourself.")
    })?;
    custom.issuer = Some(issuer.trim_end_matches('/').to_string());
    custom.authorize_url = found.authorize_url;
    custom.token_url = found.token_url;
    custom.userinfo_url = found.userinfo_url;
    custom.basic_auth = found.basic_auth;
    if custom.scopes.trim().is_empty() {
        custom.scopes = "openid email profile".into();
    }
    Ok(())
}

/// Save a provider's credentials. One of the developer's own is described
/// here too.
async fn put_provider(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, name)): Path<(String, String)>,
    Json(body): Json<ProviderBody>,
) -> ApiResult<StatusCode> {
    let app = load(&state, &id).await?;
    let mut settings = app.settings.0.clone();
    if let Some(mut custom) = body.custom {
        custom.id = name.clone();
        complete(&state, &mut custom).await?;
        match settings.custom_providers.iter_mut().find(|c| c.id == name) {
            Some(known) => *known = custom,
            None => settings.custom_providers.push(custom),
        }
        check_settings(&state, Some(&app), &mut settings).await?;
    }
    let provider = Provider::find(&settings, &name).ok_or_else(|| unknown_provider(&name))?;
    let save = providers::Save {
        client_id: &body.client_id,
        client_secret: body.client_secret.as_deref(),
        options: body.options,
    };
    providers::save_credentials(&state, &id, &provider, save)
        .await?
        .map_err(|message| ApiError::BadRequest("invalid_credentials", message.into()))?;
    if provider.custom().is_some() {
        set_providers(&state.db, &id, &settings).await?;
    }
    let data = json!({ "provider": name });
    admin.log(&state, &id, None, "provider.saved", data).await;
    Ok(StatusCode::NO_CONTENT)
}

/// Store which providers there are and which are on, and nothing else, so a
/// change to another setting at the same moment survives.
async fn set_providers(
    db: impl sqlx::PgExecutor<'_>,
    app_id: &str,
    settings: &AppSettings,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE apps SET settings = settings || jsonb_build_object('methods', $2::jsonb, 'custom_providers', $3::jsonb), \
         updated_at = now() WHERE id = $1",
    )
    .bind(app_id)
    .bind(json!(settings.methods))
    .bind(json!(settings.custom_providers))
    .execute(db)
    .await?;
    Ok(())
}

/// Forget an app's own credentials. With no shared ones to fall back to, the
/// method is turned off too, so people never meet a button that fails.
async fn delete_provider(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, name)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let app = load(&state, &id).await?;
    let mut settings = app.settings.0;
    let provider = Provider::find(&settings, &name).ok_or_else(|| unknown_provider(&name))?;
    if providers::shared(&state, app.environment, &provider).is_none() {
        settings.methods.set(&name, false);
        settings.custom_providers.retain(|custom| custom.id != name);
        settings
            .check()
            .map_err(|(code, message)| ApiError::BadRequest(code, message))?;
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM app_oauth_providers WHERE app_id = $1 AND provider = $2")
        .bind(&id)
        .bind(&name)
        .execute(&mut *tx)
        .await?;
    set_providers(&mut *tx, &id, &settings).await?;
    tx.commit().await?;
    let data = json!({ "provider": name });
    admin.log(&state, &id, None, "provider.removed", data).await;
    Ok(StatusCode::NO_CONTENT)
}
