//! Functions over HTTP: calling one, the addresses people make themselves,
//! and what their owner does with them from the command line or dashboard.

use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Path, Query, RawQuery, State as AxState};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::Response;
use axum::routing::{any, delete, get, post};
use axum::{Json, Router};
use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{Postgres, Row, query::Query as Sql};

use super::{Asked, Engine, Source, deploy};
use crate::State;
use crate::access::Caller;
use crate::databases::Access;
use crate::error::{ApiError, ApiResult};
use crate::routes::{caller, header_of, json_body};

const MOST_REQUEST: usize = 20 * 1024 * 1024;

/// What only the owner may do.
pub fn owner() -> Router<Arc<State>> {
    Router::new()
        .route("/functions", get(overview))
        .route("/functions/deploy", post(deploy))
        .route("/functions/run/{name}", post(run_as))
        .route("/functions/deployments", get(deployments))
        .route("/functions/deployments/{id}/activate", post(go_back))
        .route("/functions/variables", get(variables))
        .route(
            "/functions/variables/{name}",
            axum::routing::put(set_variable).delete(delete_variable),
        )
        .route("/functions/logs", get(logs))
        .route("/functions/jobs", get(jobs))
        .route("/functions/jobs/{id}", delete(cancel))
        // JSON has the code in quotes, which takes more room.
        .layer(DefaultBodyLimit::max(deploy::MOST_CODE * 2))
}

pub fn addresses() -> Router<Arc<State>> {
    Router::new()
        .route("/http/{key}", any(address_root))
        .route("/http/{key}/{*path}", any(address))
        .layer(DefaultBodyLimit::max(MOST_REQUEST))
}

async fn engine(state: &State, headers: &HeaderMap) -> ApiResult<Arc<Engine>> {
    let caller = caller(state, headers).await?;
    // The dashboard, which has seen to it that they may.
    let trusted =
        header_of(headers, "x-control-token").is_some_and(|given| state.is_control(given));
    if caller.access != Access::Secret && !trusted {
        return Err(ApiError::Forbidden(
            "This needs the database's secret key.".into(),
        ));
    }
    state.engines.of(&caller.database)
}

fn answer(value: &Value) -> Json<Value> {
    Json(json!({ "data": value }))
}

/// Run a function by its name, as whoever is signed in.
pub async fn call(
    AxState(state): AxState<Arc<State>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    let caller = caller(&state, &headers).await?;
    let args = json_body(&body)?;
    let done = state
        .engines
        .of(&caller.database)?
        .call(Asked {
            name,
            args,
            auth: caller.claims.clone(),
            stranger: !caller.is_owner(),
            source: Source::Call,
            request: None,
            depth: 0,
        })
        .await?;
    Ok(answer(&done.value?))
}

#[derive(Deserialize)]
struct RunAs {
    #[serde(default)]
    args: Value,
    /// Act as if this is what a sign-in says.
    #[serde(default)]
    auth: Value,
}

async fn run_as(
    AxState(state): AxState<Arc<State>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(RunAs { args, auth }): Json<RunAs>,
) -> ApiResult<Json<Value>> {
    let done = engine(&state, &headers)
        .await?
        .call(Asked {
            name,
            args,
            auth,
            stranger: false,
            source: Source::Call,
            request: None,
            depth: 0,
        })
        .await?;
    Ok(answer(&done.value?))
}

#[derive(Deserialize)]
struct Deploy {
    code: String,
    by: Option<String>,
}

async fn deploy(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
    Json(Deploy { code, by }): Json<Deploy>,
) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    let done = engine.deploy(&code, by.as_deref()).await?;
    // It goes on the list of those whose schedule we keep.
    let id = &engine.database.login.id;
    if let Err(error) = state.databases.has_functions(id).await {
        tracing::error!(?error, database = %id, "the dashboard doesn't know of its functions");
    }
    Ok(answer(&done))
}

async fn go_back(
    AxState(state): AxState<Arc<State>>,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    engine(&state, &headers).await?.go_back(id).await?;
    Ok(answer(&Value::Null))
}

#[derive(Deserialize)]
struct Variable {
    value: String,
}

async fn set_variable(
    AxState(state): AxState<Arc<State>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(Variable { value }): Json<Variable>,
) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    engine.set_variable(&name, Some(&value)).await?;
    Ok(answer(&Value::Null))
}

async fn delete_variable(
    AxState(state): AxState<Arc<State>>,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    engine(&state, &headers)
        .await?
        .set_variable(&name, None)
        .await?;
    Ok(answer(&Value::Null))
}

/// Rows as JSON, or none where nothing was ever deployed.
async fn list(
    engine: &Engine,
    query: Sql<'_, Postgres, sqlx::postgres::PgArguments>,
) -> ApiResult<Vec<Value>> {
    let rows: Result<Vec<PgRow>, _> = query
        .persistent(false)
        .fetch_all(&engine.database.pool)
        .await;
    let rows = match rows {
        Err(error)
            if error
                .as_database_error()
                .and_then(|one| one.code())
                .is_some_and(|code| code == "42P01" || code == "3F000") =>
        {
            return Ok(Vec::new());
        }
        rows => rows?,
    };
    rows.iter()
        .map(|row| Ok(row.try_get::<Value, _>(0)?))
        .collect()
}

async fn overview(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    let found = list(
        &engine,
        sqlx::query(
            "SELECT d.manifest || jsonb_build_object('id', d.id, 'by', d.made_by, 'at', d.created_at, \
               'crons', (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.name), '[]') FROM _mv.crons c)) \
             FROM _mv.active a JOIN _mv.deployments d ON d.id = a.deployment",
        ),
    )
    .await?;
    Ok(answer(&found.into_iter().next().unwrap_or_default()))
}

async fn deployments(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    let query = sqlx::query(
        "SELECT jsonb_build_object('id', d.id, 'by', d.made_by, 'at', d.created_at, \
           'functions', jsonb_array_length(d.manifest -> 'functions'), \
           'active', d.id = (SELECT deployment FROM _mv.active)) \
         FROM _mv.deployments d ORDER BY d.id DESC",
    );
    Ok(answer(&list(&engine, query).await?.into()))
}

async fn variables(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    let query = sqlx::query("SELECT to_jsonb(v) FROM _mv.variables v ORDER BY name");
    Ok(answer(&list(&engine, query).await?.into()))
}

#[derive(Deserialize)]
struct LogsAsked {
    /// Only what came after this one.
    after: Option<i64>,
    before: Option<i64>,
    function: Option<String>,
    #[serde(default)]
    errors: bool,
}

/// The latest first; or what's new since `after`, the oldest first.
async fn logs(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
    Query(asked): Query<LogsAsked>,
) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    let order = if asked.after.is_some() { "ASC" } else { "DESC" };
    let sql = format!(
        "SELECT to_jsonb(l) FROM _mv.function_logs l \
         WHERE ($1::bigint IS NULL OR id > $1) AND ($2::bigint IS NULL OR id < $2) \
           AND ($3::text IS NULL OR function = $3) AND (NOT $4 OR error IS NOT NULL) \
         ORDER BY id {order} LIMIT 100"
    );
    let query = sqlx::query(&sql)
        .bind(asked.after)
        .bind(asked.before)
        .bind(asked.function)
        .bind(asked.errors);
    Ok(answer(&list(&engine, query).await?.into()))
}

async fn jobs(AxState(state): AxState<Arc<State>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    let query = sqlx::query(
        "SELECT to_jsonb(j) FROM _mv.jobs j \
         ORDER BY finished_at IS NOT NULL, \
                  CASE WHEN finished_at IS NULL THEN run_at END, finished_at DESC LIMIT 100",
    );
    Ok(answer(&list(&engine, query).await?.into()))
}

async fn cancel(
    AxState(state): AxState<Arc<State>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let engine = engine(&state, &headers).await?;
    let mut connection = engine.database.pool.acquire().await?;
    super::call::cancel(&mut connection, &json!({ "id": id })).await?;
    Ok(answer(&Value::Null))
}

async fn address_root(
    state: AxState<Arc<State>>,
    Path(key): Path<String>,
    method: Method,
    query: RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    address(
        state,
        Path((key, String::new())),
        method,
        query,
        headers,
        body,
    )
    .await
}

/// A request to an address somebody made with http(), answered by their code.
async fn address(
    AxState(state): AxState<Arc<State>>,
    Path((key, path)): Path<(String, String)>,
    method: Method,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let token = header_of(&headers, "authorization").and_then(|it| it.strip_prefix("Bearer "));
    // It may be another service's word for itself, which is theirs to check.
    let caller = match Caller::find(&state, &key, token).await {
        Err(_) if token.is_some() => Caller::find(&state, &key, None).await?,
        found => found?,
    };
    // A secret key doesn't belong in an address, where it would be logged.
    if caller.is_owner() {
        return Err(ApiError::Unauthorized(
            "Use the database's public key in the address.",
        ));
    }
    caller.database.check_rate()?;
    let host = header_of(&headers, "host").unwrap_or("localhost");
    let mut url = url::Url::parse(&format!("https://{host}/"))
        .map_err(|_| ApiError::BadRequest("That host isn't one.".into()))?;
    url.set_path(&path);
    url.set_query(query.as_deref());
    let given: Vec<(&str, &str)> = headers
        .iter()
        .filter_map(|(name, value)| Some((name.as_str(), value.to_str().ok()?)))
        .collect();
    let sends = !body.is_empty() && !matches!(method, Method::GET | Method::HEAD);
    let done = state
        .engines
        .of(&caller.database)?
        .call(Asked {
            name: format!("{method} {}", url.path()),
            args: Value::Null,
            auth: caller.claims.clone(),
            stranger: true,
            source: Source::Http,
            request: Some(json!({
                "url": url.as_str(),
                "method": method.as_str(),
                "headers": given,
                "body": sends.then(|| BASE64_STANDARD.encode(&body)),
            })),
            depth: 0,
        })
        .await?;
    respond(&done.value?)
}

fn respond(answered: &Value) -> ApiResult<Response> {
    if answered.is_null() {
        return Err(ApiError::NotFound(
            "Nothing answers at this address.".into(),
        ));
    }
    let body = BASE64_STANDARD
        .decode(answered["body"].as_str().unwrap_or_default())
        .map_err(anyhow::Error::from)?;
    let status = answered["status"]
        .as_u64()
        .and_then(|status| StatusCode::from_u16(status.try_into().ok()?).ok())
        .filter(|status| status.as_u16() >= 200)
        .unwrap_or(StatusCode::OK);
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    for pair in answered["headers"].as_array().into_iter().flatten() {
        let (Some(name), Some(value)) = (pair[0].as_str(), pair[1].as_str()) else {
            continue;
        };
        // Everyone's addresses share one host, so nobody may leave a cookie
        // there; and the length is for us to say.
        if matches!(
            name,
            "set-cookie"
                | "content-length"
                | "transfer-encoding"
                | "connection"
                | "service-worker-allowed"
        ) {
            continue;
        }
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(value),
        ) {
            headers.append(name, value);
        }
    }
    // For the same reason a page from here is nobody's: it can't pass for
    // another's, or read anything of theirs.
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(response)
}
