use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, RawQuery, State as AxState};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Router, http::HeaderValue};
use serde_json::{Value, json};
use sqlx::postgres::PgArguments;
use sqlx::query::Query;
use sqlx::{Acquire, Postgres};
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::State;
use crate::databases::Access;
use crate::error::{ApiError, ApiResult};
use crate::query::{Params, Statement, Table};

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
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE])
        .max_age(std::time::Duration::from_secs(86_400));
    Router::new()
        .route(
            "/v1/{table}",
            get(handle).post(handle).patch(handle).delete(handle),
        )
        .layer(DefaultBodyLimit::max(MOST_BYTES))
        .layer(cors)
        .route("/healthz", get(|| async { "ok" }))
        .layer(TraceLayer::new_for_http())
        .with_state(Arc::new(state))
}

fn params(query: Option<String>) -> ApiResult<Params> {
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

async fn handle(
    AxState(state): AxState<Arc<State>>,
    method: Method,
    Path(name): Path<String>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let key = header(&headers, "x-api-key").ok_or(ApiError::Unauthorized(
        "Send your API key in the x-api-key header.",
    ))?;
    let (access, database) = state.databases.find(key).await?;
    database.check_rate()?;
    let params = params(query)?;
    let token = header(&headers, "authorization").and_then(|value| value.strip_prefix("Bearer "));
    let login = &database.login;
    let claims = match (access, token, &login.issuer, &login.audience) {
        (Access::Secret, ..) | (_, None, ..) => Value::Null,
        (_, Some(token), Some(issuer), Some(audience)) => {
            state.tokens.claims(token, issuer, audience).await?
        }
        // Better than quietly treating a signed-in person as a stranger.
        _ => {
            return Err(ApiError::Unauthorized(
                "This database doesn't know which sign-ins to trust. Choose that on its API page.",
            ));
        }
    };
    let body: Value = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body)
            .map_err(|_| ApiError::BadRequest("The body isn't JSON".into()))?
    };

    let mut connection = database.pool.acquire().await?;
    let mut transaction = connection.begin().await?;
    if method == Method::GET {
        sqlx::query("SET TRANSACTION READ ONLY")
            .execute(&mut *transaction)
            .await?;
    }
    if access == Access::Public {
        // From here until the transaction ends this is somebody else, whom
        // every table's access rules apply to.
        let claims = match &claims {
            Value::Null => String::new(),
            claims => claims.to_string(),
        };
        sqlx::query("SELECT set_config('multivrs.claims', $1, true), set_config('role', $2, true)")
            .bind(claims)
            .bind(&login.api_role)
            .execute(&mut *transaction)
            .await?;
    }
    let table = Table::load(&mut transaction, &name)
        .await?
        .filter(|table| table.guarded || access == Access::Secret)
        .ok_or_else(|| {
            ApiError::NotFound(format!(
                "There's no table called {name} that the API may reach."
            ))
        })?;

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
    let json = HeaderValue::from_static("application/json");
    let mut response = (status, answer).into_response();
    response.headers_mut().insert(header::CONTENT_TYPE, json);
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

/// Nothing is remembered between requests: each asks something different.
fn bind<'q>(sql: &'q str, values: &'q [String]) -> Query<'q, Postgres, PgArguments> {
    values
        .iter()
        .fold(sqlx::query(sql), |query, value| query.bind(value))
        .persistent(false)
}

fn bind_scalar<'q, T>(
    sql: &'q str,
    values: &'q [String],
) -> sqlx::query::QueryScalar<'q, Postgres, T, PgArguments>
where
    (T,): for<'r> sqlx::FromRow<'r, sqlx::postgres::PgRow>,
{
    values
        .iter()
        .fold(sqlx::query_scalar(sql), |query, value| query.bind(value))
        .persistent(false)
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
