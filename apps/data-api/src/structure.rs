//! What a database is made of, and changes to that, for its owner.

use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, State as AxState};
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, Executor};
use tokio::time::Duration;

use crate::State;
use crate::access::Caller;
use crate::error::{ApiError, ApiResult};
use crate::routes::caller;

const MOST_SQL: usize = 5 * 1024 * 1024;
/// Nothing between us and the caller waits longer for an answer.
const MOST_SECONDS: u64 = 55;

pub fn routes() -> Router<Arc<State>> {
    Router::new()
        .route("/database/tables", get(tables))
        .route("/database/migrations", get(migrations).post(migrate))
        .layer(DefaultBodyLimit::max(MOST_SQL))
}

async fn owner(state: &State, headers: &HeaderMap) -> ApiResult<Caller> {
    let caller = caller(state, headers).await?;
    if !caller.is_owner() {
        return Err(ApiError::Forbidden(
            "This needs the database's secret key.".into(),
        ));
    }
    Ok(caller)
}

/// Every table with its columns, and which others it points at.
async fn tables(AxState(state): AxState<Arc<State>>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let caller = owner(&state, &headers).await?;
    let tables: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object( \
           'name', c.relname, \
           'columns', (SELECT coalesce(jsonb_agg(jsonb_build_object( \
               'name', a.attname, \
               'type', CASE WHEN e.typtype = 'e' THEN 'enum' ELSE format_type(e.oid, -1) END, \
               'values', (SELECT jsonb_agg(enumlabel ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = e.oid), \
               'list', t.typcategory = 'A', \
               'nullable', NOT a.attnotnull) ORDER BY a.attnum), '[]') \
             FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid \
             JOIN pg_type e ON e.oid = CASE WHEN t.typcategory = 'A' THEN t.typelem \
                                            WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END \
             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped), \
           'points', (SELECT coalesce(jsonb_agg(DISTINCT f.relname), '[]') \
             FROM pg_constraint k JOIN pg_class f ON f.oid = k.confrelid \
             WHERE k.conrelid = c.oid AND k.contype = 'f' AND f.relnamespace = c.relnamespace) \
         ) ORDER BY c.relname), '[]') \
         FROM pg_class c \
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') \
           AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')",
    )
    .persistent(false)
    .fetch_one(&caller.database.pool)
    .await?;
    Ok(Json(json!({ "data": tables })))
}

const SETUP: &str = "CREATE SCHEMA IF NOT EXISTS _mv; \
     CREATE TABLE IF NOT EXISTS _mv.migrations ( \
       name text PRIMARY KEY, sum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Migration {
    name: String,
    sql: String,
}

impl Migration {
    fn sum(&self) -> String {
        // The same whichever way the file's lines end.
        let sum = Sha256::digest(self.sql.replace("\r\n", "\n"));
        sum.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}

/// Those already done, oldest first.
async fn migrations(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let caller = owner(&state, &headers).await?;
    let mut connection = caller.connect().await?;
    connection.execute(sqlx::raw_sql(SETUP)).await?;
    let done: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object( \
           'name', name, 'sum', sum, 'at', applied_at) ORDER BY name), '[]') FROM _mv.migrations",
    )
    .persistent(false)
    .fetch_one(&mut *connection)
    .await?;
    Ok(Json(json!({ "data": done })))
}

/// Do the ones that aren't done yet, in order, each all or not at all. The
/// first that fails stops the rest.
async fn migrate(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
    Json(given): Json<Vec<Migration>>,
) -> ApiResult<Json<Value>> {
    let caller = owner(&state, &headers).await?;
    let mut connection = caller.connect().await?;
    connection.execute(sqlx::raw_sql(SETUP)).await?;
    let ends = tokio::time::Instant::now() + Duration::from_secs(MOST_SECONDS);
    let mut done = Vec::new();
    for migration in &given {
        let mut transaction = connection.begin().await?;
        // One at a time, whoever else is deploying.
        transaction
            .execute(sqlx::raw_sql("SELECT pg_advisory_xact_lock(7305541201)"))
            .await?;
        let before: Option<String> =
            sqlx::query_scalar("SELECT sum FROM _mv.migrations WHERE name = $1")
                .bind(&migration.name)
                .fetch_optional(&mut *transaction)
                .await?;
        if let Some(before) = before {
            if before == migration.sum() {
                continue;
            }
            return Err(ApiError::Conflict(format!(
                "{} was changed after it was applied. Undo that, and put the change in a new migration.",
                migration.name
            )));
        }
        let left = ends.saturating_duration_since(tokio::time::Instant::now());
        let limits = format!(
            "SET LOCAL statement_timeout = {}; SET LOCAL lock_timeout = '10s'",
            left.as_millis().max(1)
        );
        transaction.execute(sqlx::raw_sql(&limits)).await?;
        transaction
            .execute(sqlx::raw_sql(&migration.sql))
            .await
            .map_err(|error| explain(&migration.name, error))?;
        sqlx::query("INSERT INTO _mv.migrations (name, sum) VALUES ($1, $2)")
            .bind(&migration.name)
            .bind(migration.sum())
            .execute(&mut *transaction)
            .await
            // Its own SQL ended the transaction, or changed who it is.
            .map_err(|error| explain(&migration.name, error))?;
        transaction.commit().await?;
        done.push(&migration.name);
    }
    Ok(Json(json!({ "data": done })))
}

/// What Postgres has against it, and nothing of it was kept.
fn explain(name: &str, error: sqlx::Error) -> ApiError {
    let Some(said) = error.as_database_error() else {
        return error.into();
    };
    let line = said
        .try_downcast_ref::<sqlx::postgres::PgDatabaseError>()
        .and_then(|one| one.hint())
        .map(|hint| format!(" {hint}"))
        .unwrap_or_default();
    ApiError::BadRequest(format!(
        "{name} wasn't applied: {}.{line}",
        said.message().trim_end_matches('.')
    ))
}
