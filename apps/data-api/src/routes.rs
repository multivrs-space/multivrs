use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, RawQuery, State as AxState};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Router, http::HeaderValue};
use serde_json::{Value, json};
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::State;
use crate::access::Caller;
use crate::documents::{self, Find, Write};
use crate::error::{ApiError, ApiResult};
use crate::{functions, socket, structure, work};

const MOST_BYTES: usize = 1024 * 1024;

pub fn router(state: Arc<State>) -> Router {
    // Keys are sent on purpose and never by the browser itself, so any site
    // may call this.
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::HeaderName::from_static("x-api-key"),
        ])
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        .max_age(std::time::Duration::from_secs(86_400));
    Router::new()
        .route(
            "/v1/{table}",
            get(handle).post(handle).patch(handle).delete(handle),
        )
        .route("/v1/documents/~batch", post(batch))
        .route("/v1/documents/{collection}", get(documents).post(documents))
        .route(
            "/v1/documents/{collection}/{id}",
            get(document).put(document).patch(document).delete(document),
        )
        .route("/v1/functions/{name}", post(functions::routes::call))
        .layer(DefaultBodyLimit::max(MOST_BYTES))
        .layer(cors)
        .merge(functions::routes::owner())
        .merge(structure::routes())
        .merge(functions::routes::addresses())
        .route("/live", get(socket::open))
        .route("/healthz", get(|| async { "ok" }))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

pub fn header_of<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

pub async fn caller(state: &State, headers: &HeaderMap) -> ApiResult<Caller> {
    let key = header_of(headers, "x-api-key").ok_or(ApiError::Unauthorized(
        "Send your API key in the x-api-key header.",
    ))?;
    let token = header_of(headers, "authorization").and_then(|value| value.strip_prefix("Bearer "));
    let caller = Caller::find(state, key, token).await?;
    caller.database.check_rate()?;
    Ok(caller)
}

pub fn json_body(body: &[u8]) -> ApiResult<Value> {
    if body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(body).map_err(|_| ApiError::BadRequest("The body isn't JSON".into()))
}

fn json_answer(status: StatusCode, body: String) -> Response {
    let mut response = (status, body).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn documents(
    AxState(state): AxState<Arc<State>>,
    Path(collection): Path<String>,
    method: Method,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let caller = caller(&state, &headers).await?;
    if method == Method::GET {
        let find = Find::parse(&collection, &query.unwrap_or_default())?;
        let (documents, next) = documents::find(&caller, &find).await?;
        let next = serde_json::to_string(&next).map_err(anyhow::Error::from)?;
        let answer = format!("{{\"data\":[{}],\"next\":{next}}}", documents.join(","));
        return Ok(json_answer(StatusCode::OK, answer));
    }
    let made =
        documents::write(&caller, vec![Write::create(collection, json_body(&body)?)?]).await?;
    one_document(StatusCode::CREATED, made)
}

async fn document(
    AxState(state): AxState<Arc<State>>,
    Path((collection, id)): Path<(String, String)>,
    method: Method,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let caller = caller(&state, &headers).await?;
    if method == Method::GET {
        let found = documents::get(&caller, &collection, &id).await?;
        return Ok(json_answer(StatusCode::OK, format!("{{\"data\":{found}}}")));
    }
    let body = json_body(&body)?;
    let write = work::write(&method, collection, id, &query.unwrap_or_default(), body)?;
    one_document(
        StatusCode::OK,
        documents::write(&caller, vec![write]).await?,
    )
}

/// Several changes that happen together or not at all.
async fn batch(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let caller = caller(&state, &headers).await?;
    let writes = Write::many(json_body(&body)?)?;
    let answers = documents::write(&caller, writes).await?;
    let answer = format!("{{\"data\":[{}]}}", answers.join(","));
    Ok(json_answer(StatusCode::OK, answer))
}

fn one_document(status: StatusCode, mut made: Vec<String>) -> ApiResult<Response> {
    let made = made.pop().unwrap_or_else(|| "null".into());
    Ok(json_answer(status, format!("{{\"data\":{made}}}")))
}

async fn handle(
    AxState(state): AxState<Arc<State>>,
    method: Method,
    Path(name): Path<String>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let caller = caller(&state, &headers).await?;
    let body = json_body(&body)?;
    let mut connection = caller.connect().await?;
    let mut transaction = caller.begin(&mut connection, method == Method::GET).await?;
    let query = query.unwrap_or_default();
    let done = work::table(&caller, &mut transaction, &method, &name, &query, &body).await?;
    // What only read has nothing to wait for; it's ended on the way back.
    if method != Method::GET {
        transaction.commit().await?;
    }
    Ok(json_answer(done.status, done.answer))
}

/// For a path that isn't a table.
pub async fn fallback() -> impl IntoResponse {
    (
        StatusCode::NOT_FOUND,
        axum::Json(json!({ "error": { "code": "not_found", "message": "Not found." } })),
    )
}
