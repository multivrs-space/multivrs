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
use crate::access::{Caller, bind, bind_scalar};
use crate::documents::{self, Find, Write};
use crate::error::{ApiError, ApiResult};
use crate::query::{Params, Statement, Table};
use crate::socket;

const MOST_BYTES: usize = 1024 * 1024;

pub fn router(state: State) -> Router {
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
        .layer(DefaultBodyLimit::max(MOST_BYTES))
        .layer(cors)
        .route("/live", get(socket::open))
        .route("/healthz", get(|| async { "ok" }))
        .layer(TraceLayer::new_for_http())
        .with_state(Arc::new(state))
}

pub fn params(query: Option<String>) -> ApiResult<Params> {
    let mut params = Params::default();
    let list = |value: &str| value.split(',').map(|one| one.trim().to_string()).collect();
    let number = |name: &str, value: &str| {
        value
            .parse::<i64>()
            .map_err(|_| ApiError::BadRequest(format!("{name} takes a number")))
    };
    for (name, value) in url::form_urlencoded::parse(query.unwrap_or_default().as_bytes()) {
        match &*name {
            "select" => params.select = list(&value),
            "filter" => params.filters.push(value.into_owned()),
            "order" => params.order = list(&value),
            "limit" => params.limit = Some(number("limit", &value)?),
            "offset" => params.offset = Some(number("offset", &value)?),
            "count" => params.count = value == "true",
            "on_conflict" => params.on_conflict = list(&value),
            _ => {
                return Err(ApiError::BadRequest(format!(
                    "There's no option called {name}"
                )));
            }
        }
    }
    Ok(params)
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

async fn caller(state: &State, headers: &HeaderMap) -> ApiResult<Caller> {
    let key = header(headers, "x-api-key").ok_or(ApiError::Unauthorized(
        "Send your API key in the x-api-key header.",
    ))?;
    let token = header(headers, "authorization").and_then(|value| value.strip_prefix("Bearer "));
    let caller = Caller::find(state, key, token).await?;
    caller.database.check_rate()?;
    Ok(caller)
}

fn json_body(body: &[u8]) -> ApiResult<Value> {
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
    let mut version = None;
    for (name, value) in url::form_urlencoded::parse(query.unwrap_or_default().as_bytes()) {
        match (&*name, value.parse()) {
            ("version", Ok(number)) => version = Some(number),
            _ => {
                return Err(ApiError::BadRequest(format!(
                    "{name}={value} isn't an option"
                )));
            }
        }
    }
    let body = json_body(&body)?;
    let write = match method {
        Method::PUT => Write::set(collection, id, body, version)?,
        Method::PATCH => Write::update(collection, id, body, version)?,
        _ => Write::delete(collection, id, version),
    };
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
    let params = params(query)?;
    let body = json_body(&body)?;

    let mut connection = caller.connect().await?;
    let mut transaction = caller.begin(&mut connection, method == Method::GET).await?;
    let table = Table::load_open(&mut transaction, &name, &caller).await?;

    let mut answer = String::from("{");
    let status = if method == Method::GET {
        let rows = text(&mut transaction, &table.select(&params)?).await?;
        answer.push_str(&format!("\"data\":{rows}"));
        if params.count {
            let Statement { sql, values } = table.count(&params)?;
            let count: i64 = bind_scalar(&sql, &values)
                .fetch_one(&mut *transaction)
                .await?;
            answer.push_str(&format!(",\"count\":{count}"));
        }
        StatusCode::OK
    } else {
        let statement = if method == Method::POST {
            table.insert(&body, &params)?
        } else if method == Method::PATCH {
            table.update(&body, &params)?
        } else {
            table.delete(&params)?
        };
        if params.select.is_empty() {
            let done = bind(&statement.sql, &statement.values)
                .execute(&mut *transaction)
                .await?;
            answer.push_str(&format!("\"count\":{}", done.rows_affected()));
        } else {
            let rows = text(&mut transaction, &statement).await?;
            answer.push_str(&format!("\"data\":{rows}"));
        }
        if method == Method::POST {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        }
    };
    transaction.commit().await?;
    answer.push('}');
    Ok(json_answer(status, answer))
}

async fn text(connection: &mut sqlx::PgConnection, statement: &Statement) -> ApiResult<String> {
    Ok(bind_scalar(&statement.sql, &statement.values)
        .fetch_one(connection)
        .await?)
}

/// For a path that isn't a table.
pub async fn fallback() -> impl IntoResponse {
    (
        StatusCode::NOT_FOUND,
        axum::Json(json!({ "error": { "code": "not_found", "message": "Not found." } })),
    )
}
