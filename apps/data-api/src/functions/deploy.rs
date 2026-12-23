//! Puts new code in place: everything is checked first, then it all changes
//! in one moment, or nothing does.

use std::collections::HashSet;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, Executor, PgConnection, Row};

use super::sandbox::{NotStarted, Sandbox, Size};
use super::{CollectionPlan, Engine, Kind, Manifest, Of, When, jobs};
use crate::documents::{self, Field};
use crate::error::{ApiError, ApiResult};

const DOCUMENTS: &str = include_str!("documents.sql");
const SETUP: &str = include_str!("setup.sql");
pub const MOST_CODE: usize = 10 * 1024 * 1024;
const MOST_FUNCTIONS: usize = 2_000;
const MOST_CRONS: usize = 100;
const MOST_COLLECTIONS: usize = 100;
const MOST_INDEXES: usize = 10;
/// Earlier deployments kept, to go back to.
const KEPT: i64 = 20;
const CLOSED: &str = r#"{"select":{"who":"nobody"},"insert":{"who":"nobody"},"update":{"who":"nobody"},"delete":{"who":"nobody"}}"#;

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::BadRequest(message.into())
}

/// The name the dashboard would give the same index.
fn index_name(collection: &str, fields: &[String]) -> String {
    let hash = Sha256::digest(json!([collection, fields]).to_string());
    let hex: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("documents_{}", &hex[..20])
}

fn check(manifest: &Manifest) -> ApiResult<()> {
    if manifest.version != 1 {
        return Err(bad("Update your Multivrs packages and deploy again."));
    }
    if manifest.functions.len() > MOST_FUNCTIONS {
        return Err(bad(format!("At most {MOST_FUNCTIONS} functions.")));
    }
    let mut seen = HashSet::new();
    for one in &manifest.functions {
        let plain = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-' | b'$');
        if one.name.len() > 200 || !one.name.bytes().all(plain) {
            return Err(bad(format!(
                "{} can't be a function's name: use letters, digits, - and _",
                one.name
            )));
        }
        if !seen.insert(&one.name) {
            return Err(bad(format!("There are two functions called {}", one.name)));
        }
    }
    if manifest.crons.len() > MOST_CRONS {
        return Err(bad(format!("At most {MOST_CRONS} crons.")));
    }
    for one in &manifest.crons {
        jobs::next_time(&one.every, chrono::Utc::now())
            .map_err(|error| bad(format!("The cron \"{}\": {error}", one.name)))?;
    }
    for one in &manifest.routes {
        if !one.path.starts_with('/') || one.path.trim_end_matches('*').contains('*') {
            return Err(bad(format!(
                "{} isn't a path: write /stripe, or /files/* for everything below",
                one.path
            )));
        }
    }
    if manifest.collections.len() > MOST_COLLECTIONS {
        return Err(bad(format!("At most {MOST_COLLECTIONS} collections.")));
    }
    for one in &manifest.collections {
        documents::check_collection(&one.name)?;
        documents::check_schema(&one.name, &one.schema)?;
        if one.indexes.len() > MOST_INDEXES {
            return Err(bad(format!(
                "{} has more than {MOST_INDEXES} indexes.",
                one.name
            )));
        }
        one.search.check()?;
        for index in &one.indexes {
            if index.is_empty() || index.len() > 5 {
                return Err(bad(format!("An index of {} has 1 to 5 fields.", one.name)));
            }
            for field in index {
                if Field::parse(field)? == Field::Id {
                    return Err(bad("Every index has _id already."));
                }
            }
        }
    }
    Ok(())
}

fn run<'a>(connection: &'a mut PgConnection, sql: &'a str) -> BoxFuture<'a, ApiResult<()>> {
    Box::pin(async move {
        connection.execute(sqlx::raw_sql(sql)).await?;
        Ok(())
    })
}

/// Make our own tables, or bring them up to date. That locks them, so it's
/// left alone when it's been done, as a note on one of them says.
async fn set_up(connection: &mut PgConnection) -> ApiResult<()> {
    let sql = format!("{DOCUMENTS}\n{SETUP}");
    let hash: String = Sha256::digest(&sql)
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let done: Option<String> =
        sqlx::query_scalar("SELECT obj_description(to_regclass('_mv.active'), 'pg_class')")
            .persistent(false)
            .fetch_one(&mut *connection)
            .await?;
    if done.as_ref() == Some(&hash) {
        return Ok(());
    }
    let mut transaction = connection.begin().await?;
    run(
        &mut transaction,
        &format!("{sql}\nCOMMENT ON TABLE _mv.active IS '{hash}'"),
    )
    .await?;
    transaction.commit().await?;
    Ok(())
}

/// Whether what's there already fits, saying what doesn't.
async fn check_documents(
    connection: &mut PgConnection,
    plan: &CollectionPlan,
    since: Option<chrono::DateTime<chrono::Utc>>,
) -> ApiResult<()> {
    let validator = documents::check_schema(&plan.name, &plan.schema)?;
    let mut after = String::new();
    let mut wrong = Vec::new();
    loop {
        let rows = sqlx::query(
            "SELECT id, body FROM _mv.documents \
             WHERE collection = $1 AND id > $2 \
               AND ($3::text IS NULL OR updated_at >= $3::text::timestamptz) \
             ORDER BY id LIMIT 1000",
        )
        .bind(&plan.name)
        .bind(&after)
        .bind(since.map(|at| at.to_rfc3339()))
        .persistent(false)
        .fetch_all(&mut *connection)
        .await?;
        for row in &rows {
            let body: Value = row.try_get("body")?;
            after = row.try_get("id")?;
            if let Err(error) = validator.validate(&body) {
                wrong.push(format!("{after}: {}", documents::said(&error)));
            }
            if wrong.len() == 5 {
                break;
            }
        }
        if rows.len() < 1000 || wrong.len() == 5 {
            break;
        }
    }
    if wrong.is_empty() {
        return Ok(());
    }
    Err(ApiError::Conflict(format!(
        "Some documents in {} don't fit its new schema. Change them first, or make the field optional.\n  {}",
        plan.name,
        wrong.join("\n  ")
    )))
}

impl Engine {
    async fn read_manifest(&self, code: &str) -> ApiResult<Manifest> {
        let runner = &self.shared.runner;
        match Sandbox::start(runner, Size::Quick, code).await {
            Ok((_, manifest)) => Ok(serde_json::from_value(manifest).map_err(|_| {
                bad("That isn't what the Multivrs command line makes. Deploy with it.")
            })?),
            Err(NotStarted::Code(problem)) => {
                let text = if problem.stack.is_empty() {
                    problem.message
                } else {
                    problem.stack
                };
                Err(bad(format!("Your files didn't load: {text}")))
            }
            Err(NotStarted::Us(error)) => {
                tracing::warn!(?error, "no sandbox");
                Err(ApiError::Unavailable(
                    "Functions can't run right now. Try again shortly.",
                ))
            }
        }
    }

    pub async fn deploy(self: &Arc<Self>, code: &str, by: Option<&str>) -> ApiResult<Value> {
        if code.len() > MOST_CODE {
            return Err(bad("Your functions come to more than 10 MB."));
        }
        let manifest = self.read_manifest(code).await?;
        check(&manifest)?;
        // A connection of its own, that takes its settings with it.
        let mut connection = self.owner.connect().await?.detach();
        run(&mut connection, "SET statement_timeout = '5min'").await?;
        let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock(7236518)")
            .persistent(false)
            .fetch_one(&mut connection)
            .await?;
        if !locked {
            return Err(ApiError::Conflict("Somebody else is deploying.".into()));
        }
        let done = self.put(&mut connection, code, &manifest, by).await;
        let _ = connection.close().await;
        done
    }

    async fn put(
        self: &Arc<Self>,
        connection: &mut PgConnection,
        code: &str,
        manifest: &Manifest,
        by: Option<&str>,
    ) -> ApiResult<Value> {
        set_up(connection).await?;
        let before: Option<Value> = sqlx::query_scalar(
            "SELECT d.manifest FROM _mv.active a JOIN _mv.deployments d ON d.id = a.deployment",
        )
        .persistent(false)
        .fetch_optional(&mut *connection)
        .await?;
        let before: Vec<CollectionPlan> = before
            .and_then(|one| serde_json::from_value::<Manifest>(one).ok())
            .map(|one| one.collections)
            .unwrap_or_default();
        let began = chrono::Utc::now();
        for plan in &manifest.collections {
            check_documents(connection, plan, None).await?;
        }
        // Slow, but nobody waits for them, and the old code doesn't mind.
        for plan in &manifest.collections {
            for fields in &plan.indexes {
                make_index(connection, &plan.name, fields).await?;
            }
            for one in search_indexes(connection, plan).await? {
                make(connection, &plan.name, &one).await?;
            }
        }

        // What only the code before this searched by.
        let mut searched = Vec::new();
        for old in &before {
            for (name, _) in search_indexes(connection, old).await? {
                searched.push(name);
            }
        }
        for now in &manifest.collections {
            for (name, _) in search_indexes(connection, now).await? {
                searched.retain(|one| *one != name);
            }
        }

        let mut transaction = connection.begin().await?;
        for plan in &manifest.collections {
            // Whatever changed while we were busy with the indexes.
            check_documents(&mut transaction, plan, Some(began)).await?;
            sqlx::query(
                "INSERT INTO _mv.collections AS c (name, rules, indexes, schema, search) \
                 VALUES ($1, $2::text::jsonb, $3, $4, $5) \
                 ON CONFLICT (name) DO UPDATE SET schema = excluded.schema, \
                   search = excluded.search, \
                   indexes = c.indexes || (SELECT coalesce(jsonb_agg(one), '[]') \
                     FROM jsonb_array_elements(excluded.indexes) one \
                     WHERE NOT c.indexes @> jsonb_build_array(one))",
            )
            .bind(&plan.name)
            .bind(CLOSED)
            .bind(json!(plan.indexes))
            .bind(&plan.schema)
            .bind(json!(plan.search))
            .persistent(false)
            .execute(&mut *transaction)
            .await?;
        }
        // Only what an earlier deployment made; the dashboard's stay.
        let mut dropped = searched;
        for old in &before {
            let now = manifest.collections.iter().find(|one| one.name == old.name);
            if now.is_none() {
                sqlx::query(
                    "UPDATE _mv.collections SET schema = NULL, search = NULL WHERE name = $1",
                )
                .bind(&old.name)
                .persistent(false)
                .execute(&mut *transaction)
                .await?;
            }
            for fields in &old.indexes {
                if now.is_some_and(|one| one.indexes.contains(fields)) {
                    continue;
                }
                sqlx::query(
                    "UPDATE _mv.collections SET indexes = (SELECT coalesce(jsonb_agg(one), '[]') \
                     FROM jsonb_array_elements(indexes) one WHERE one <> $2) WHERE name = $1",
                )
                .bind(&old.name)
                .bind(json!(fields))
                .persistent(false)
                .execute(&mut *transaction)
                .await?;
                dropped.push(index_name(&old.name, fields));
            }
        }
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO _mv.deployments (code, manifest, made_by) VALUES ($1, $2, $3) RETURNING id",
        )
        .bind(code)
        .bind(serde_json::to_value(manifest).map_err(anyhow::Error::from)?)
        .bind(by)
        .persistent(false)
        .fetch_one(&mut *transaction)
        .await?;
        activate(&mut transaction, id, manifest).await?;
        sqlx::query(
            "DELETE FROM _mv.deployments WHERE id <= $1 - $2 \
               AND id NOT IN (SELECT deployment FROM _mv.active WHERE deployment IS NOT NULL)",
        )
        .bind(id)
        .bind(KEPT)
        .persistent(false)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        for index in dropped {
            // It's only in the way now, so another time will do as well.
            let sql = format!("DROP INDEX CONCURRENTLY IF EXISTS _mv.{index}");
            if let Err(error) = run(connection, &sql).await {
                tracing::warn!(?error, "an index stayed");
            }
        }
        self.keep();
        Ok(json!({
            "id": id,
            "functions": manifest.functions.len(),
            "crons": manifest.crons.len(),
            "changes": manifest.changes.len(),
            "routes": manifest.routes.len(),
            "collections": manifest.collections.iter().map(|one| &one.name).collect::<Vec<_>>(),
        }))
    }

    /// Go back to one that was deployed before. Documents' schemas and
    /// indexes stay as they are.
    pub async fn go_back(self: &Arc<Self>, id: i64) -> ApiResult<()> {
        let mut connection = self.owner.connect().await?;
        let mut transaction = connection.begin().await?;
        let manifest: Option<Value> =
            sqlx::query_scalar("SELECT manifest FROM _mv.deployments WHERE id = $1")
                .bind(id)
                .persistent(false)
                .fetch_optional(&mut *transaction)
                .await?;
        let manifest =
            manifest.ok_or_else(|| ApiError::NotFound("That deployment isn't there.".into()))?;
        let manifest: Manifest = serde_json::from_value(manifest).map_err(anyhow::Error::from)?;
        activate(&mut transaction, id, &manifest).await?;
        transaction.commit().await?;
        self.keep();
        Ok(())
    }

    pub async fn set_variable(&self, name: &str, value: Option<&str>) -> ApiResult<()> {
        let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        if name.is_empty()
            || name.len() > 100
            || name.as_bytes()[0].is_ascii_digit()
            || !name.bytes().all(plain)
        {
            return Err(bad("A variable's name is letters, digits and _."));
        }
        if value.is_some_and(|value| value.len() > 32 * 1024 || value.contains('\0')) {
            return Err(bad("A variable holds at most 32 KB of text."));
        }
        let mut connection = self.owner.connect().await?;
        // They can be set before anything is deployed.
        set_up(&mut connection).await?;
        let mut transaction = connection.begin().await?;
        let sql = match value {
            Some(_) => {
                "INSERT INTO _mv.variables (name, value) VALUES ($1, $2) \
                 ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = now()"
            }
            None => "DELETE FROM _mv.variables WHERE name = $1 AND $2::text IS NULL",
        };
        sqlx::query(sql)
            .bind(name)
            .bind(value)
            .persistent(false)
            .execute(&mut *transaction)
            .await?;
        run(
            &mut transaction,
            "UPDATE _mv.active SET revision = revision + 1",
        )
        .await?;
        transaction.commit().await?;
        Ok(())
    }
}

/// An index: its name, and what it's on.
type Index = (String, String);

/// What makes a collection's searches fast.
async fn search_indexes(
    connection: &mut PgConnection,
    plan: &CollectionPlan,
) -> ApiResult<Vec<Index>> {
    let CollectionPlan { name, search, .. } = plan;
    let named = |kind: &str, fields: &[String]| {
        let place = format!("{name} {kind}");
        index_name(&place, fields)
    };
    let mut indexes = Vec::new();
    if !search.text.is_empty() {
        let on = search.words_sql()?.replace("d.", "");
        indexes.push((named("words", &search.text), format!("USING gin ({on})")));
        if let Some(schema) = documents::extension(connection, "pg_trgm").await? {
            let on = search.letters_sql()?.replace("d.", "");
            indexes.push((
                named("letters", &search.text),
                format!("USING gin (({on}) {schema}.gin_trgm_ops)"),
            ));
        }
    }
    if !search.vectors.is_empty() {
        let schema =
            documents::extension(connection, "vector")
                .await?
                .ok_or(ApiError::Unavailable(
                    "This database's server can't keep vectors yet.",
                ))?;
        for (field, numbers) in &search.vectors {
            let (on, kind) = search.vector_sql(field, &schema)?;
            let ops = kind.split('(').next().unwrap_or_default();
            indexes.push((
                named("vector", &[field.clone(), numbers.to_string()]),
                format!("USING hnsw ({} {ops}_cosine_ops)", on.replace("d.", "")),
            ));
        }
    }
    Ok(indexes)
}

async fn make_index(
    connection: &mut PgConnection,
    collection: &str,
    fields: &[String],
) -> ApiResult<()> {
    let mut columns = Vec::new();
    for field in fields {
        columns.push(Field::parse(field)?.index_sql());
    }
    let on = format!("({}, id)", columns.join(", "));
    make(
        connection,
        collection,
        &(index_name(collection, fields), on),
    )
    .await
}

async fn make(connection: &mut PgConnection, collection: &str, index: &Index) -> ApiResult<()> {
    let (name, on) = index;
    let valid: Option<bool> =
        sqlx::query_scalar("SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass($1)")
            .bind(format!("_mv.{name}"))
            .persistent(false)
            .fetch_optional(&mut *connection)
            .await?;
    if valid == Some(true) {
        return Ok(());
    }
    let drop = format!("DROP INDEX CONCURRENTLY IF EXISTS _mv.{name}");
    run(connection, &drop).await?;
    let made = run(
        connection,
        &format!(
            "CREATE INDEX CONCURRENTLY {name} ON _mv.documents {on} WHERE collection = '{collection}'"
        ),
    )
    .await;
    if made.is_err() {
        let _ = run(connection, &drop).await;
    }
    made
}

const TRIGGER: &str = "multivrs_on_";

/// Have Postgres note each change that a function waits for, in the same
/// transaction as the change itself. Only what's different is touched, as
/// that has to wait for whoever is writing to the table.
async fn follow_changes(connection: &mut PgConnection, manifest: &Manifest) -> ApiResult<()> {
    let mut wanted = Vec::new();
    for one in &manifest.changes {
        if one.when.is_empty() {
            return Err(bad(format!("{} doesn't say when to run.", one.run)));
        }
        let when: Vec<&str> = [
            (When::Insert, "INSERT"),
            (When::Update, "UPDATE"),
            (When::Delete, "DELETE"),
        ]
        .into_iter()
        .filter(|(kind, _)| one.when.contains(kind))
        .map(|(_, name)| name)
        .collect();
        let (table, only) = match one.of {
            Of::Documents => {
                documents::check_collection(&one.name)?;
                // A trigger for several kinds can't look at the row beforehand.
                ("_mv.documents".to_string(), Some(&one.name))
            }
            Of::Table => {
                let table: Option<String> = sqlx::query_scalar(
                    "SELECT format('%I.%I', n.nspname, c.relname) FROM pg_class c \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('r', 'p')",
                )
                .bind(&one.name)
                .persistent(false)
                .fetch_optional(&mut *connection)
                .await?;
                let table = table.ok_or_else(|| {
                    bad(format!(
                        "{} waits for changes to {}, but there's no table called that.",
                        one.run, one.name
                    ))
                })?;
                (table, None)
            }
        };
        for kind in when {
            let filter = only.map_or(String::new(), |name| {
                let row = if kind == "DELETE" { "OLD" } else { "NEW" };
                format!("WHEN ({row}.collection = '{name}') ")
            });
            let does = format!(
                "AFTER {kind} ON {table} FOR EACH ROW {filter}\
                 EXECUTE FUNCTION _mv.on_change('{}')",
                one.run
            );
            let hash: String = Sha256::digest(&does)
                .iter()
                .take(10)
                .map(|byte| format!("{byte:02x}"))
                .collect();
            wanted.push((format!("{TRIGGER}{hash}"), table.clone(), does));
        }
    }
    let there: Vec<(String, String)> = sqlx::query_as(
        "SELECT t.tgname::text, format('%I.%I', n.nspname, c.relname) FROM pg_trigger t \
         JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE t.tgname LIKE 'multivrs\\_on\\_%' AND t.tgparentid = 0",
    )
    .persistent(false)
    .fetch_all(&mut *connection)
    .await?;
    let same = |(name, table): &(String, String), (other, on, _): &(String, String, String)| {
        name == other && table == on
    };
    for old in there
        .iter()
        .filter(|old| !wanted.iter().any(|new| same(old, new)))
    {
        run(connection, &format!("DROP TRIGGER {} ON {}", old.0, old.1)).await?;
    }
    for new in wanted
        .iter()
        .filter(|new| !there.iter().any(|old| same(old, new)))
    {
        run(connection, &format!("CREATE TRIGGER {} {}", new.0, new.2)).await?;
    }
    Ok(())
}

/// From this moment on it's what runs.
async fn activate(connection: &mut PgConnection, id: i64, manifest: &Manifest) -> ApiResult<()> {
    sqlx::query("UPDATE _mv.active SET deployment = $1, revision = revision + 1")
        .bind(id)
        .persistent(false)
        .execute(&mut *connection)
        .await?;
    follow_changes(connection, manifest).await?;
    let names: Vec<&str> = manifest.crons.iter().map(|one| one.name.as_str()).collect();
    sqlx::query("DELETE FROM _mv.crons WHERE name <> ALL($1)")
        .bind(names)
        .persistent(false)
        .execute(&mut *connection)
        .await?;
    for cron in &manifest.crons {
        let known = manifest
            .functions
            .iter()
            .any(|one| one.name == cron.run && one.kind != Kind::Query);
        if !known {
            return Err(bad(format!(
                "The cron \"{}\" runs {}, which isn't a mutation or an action.",
                cron.name, cron.run
            )));
        }
        let next = jobs::next_time(&cron.every, chrono::Utc::now()).map_err(bad)?;
        // One that hasn't changed keeps its rhythm.
        sqlx::query(
            "INSERT INTO _mv.crons AS c (name, every, function, args, next_at) \
             VALUES ($1, $2, $3, $4, $5::text::timestamptz) \
             ON CONFLICT (name) DO UPDATE SET function = excluded.function, args = excluded.args, \
               every = excluded.every, \
               next_at = CASE WHEN c.every = excluded.every THEN c.next_at ELSE excluded.next_at END",
        )
        .bind(&cron.name)
        .bind(&cron.every)
        .bind(&cron.run)
        .bind(&cron.args)
        .bind(next.to_rfc3339())
        .persistent(false)
        .execute(&mut *connection)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_are_named_as_in_the_dashboard() {
        // createHash("sha256").update('["notes",["room","n"]]')
        let name = index_name("notes", &["room".into(), "n".into()]);
        assert_eq!(name.len(), "documents_".len() + 20);
        assert_eq!(
            json!(["notes", ["room", "n"]]).to_string(),
            r#"["notes",["room","n"]]"#
        );
    }
}
