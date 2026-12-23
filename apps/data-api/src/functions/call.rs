//! Runs one function. A query or mutation is one transaction from beginning
//! to end; an action is none, and reaches the database through the others.

use std::sync::Arc;
use std::time::Duration;

use axum::http::{Method, StatusCode};
use futures_util::future::BoxFuture;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Connection, Executor, PgConnection, Row};
use tokio::task::JoinSet;
use tokio::time::{Instant, timeout_at};

use super::outside::Streams;
use super::sandbox::{Heard, Problem};
use super::{Deployed, Engine, Entry, Kind};
use crate::error::{ApiError, ApiResult};
use crate::work::{self, Read};

const QUICK: Duration = Duration::from_secs(10);
const ACTION: Duration = Duration::from_secs(10 * 60);
/// What one transaction may ask of the database.
const MOST_ASKED: usize = 4_096;
/// How deep functions may call each other.
const MOST_DEEP: usize = 8;
const TRIES: u32 = 10;
const MOST_ROWS: usize = 10_000;
const MOST_AHEAD: Duration = Duration::from_secs(5 * 366 * 86_400);
const MOST_ARGS: usize = 1024 * 1024;

/// What had a function run.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Source {
    Call,
    Live,
    Job,
    Http,
    /// Another function.
    Function,
}

impl Source {
    pub fn name(self) -> &'static str {
        match self {
            Self::Call => "call",
            Self::Live => "live",
            Self::Job => "job",
            Self::Http => "http",
            Self::Function => "function",
        }
    }
}

#[derive(Clone)]
pub struct Asked {
    pub name: String,
    pub args: Value,
    /// What the sign-in says about whoever is asking, or null.
    pub auth: Value,
    /// Somebody outside: only public functions, and no details of errors.
    pub stranger: bool,
    pub source: Source,
    /// A request to an address of theirs, instead of a call by name.
    pub request: Option<Value>,
    pub depth: usize,
}

pub struct Answered {
    pub value: ApiResult<Value>,
    /// What it read, up to where it went wrong if it did.
    pub reads: Vec<Read>,
}

/// What a transaction has gathered on its way.
#[derive(Default)]
struct Gathered {
    reads: Vec<Read>,
    lines: Vec<Value>,
    asked: usize,
    scheduled: bool,
    /// How deep the steps are that can still be undone on their own.
    marks: Vec<usize>,
    /// A read that Postgres refused ended the transaction with it.
    broken: Option<String>,
}

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::BadRequest(message.into())
}

/// An error as its caller hears it, and as its owner sees it in the logs.
fn told(asked: &Asked, problem: Problem) -> (ApiError, String) {
    let log = if problem.stack.is_empty() {
        problem.message.clone()
    } else {
        problem.stack
    };
    let error = match problem.data {
        Some(data) => ApiError::Function {
            code: problem.code.unwrap_or_else(|| "function_error".into()),
            message: problem.message,
            data: Some(data),
        },
        None => ApiError::Crashed {
            name: asked.name.clone(),
            message: problem.message,
            shown: !asked.stranger,
        },
    };
    (error, log)
}

#[derive(Deserialize)]
struct Database {
    method: String,
    path: String,
    query: String,
    body: Value,
}

#[derive(Deserialize)]
struct Named {
    name: String,
    #[serde(default)]
    args: Value,
}

#[derive(Deserialize)]
struct Scheduled {
    name: String,
    #[serde(default)]
    args: Value,
    at: f64,
}

#[derive(Deserialize)]
struct Sql {
    text: Vec<String>,
    values: Vec<Value>,
}

fn given<T: serde::de::DeserializeOwned>(value: Value) -> ApiResult<T> {
    serde_json::from_value(value).map_err(|error| bad(error.to_string()))
}

impl Engine {
    /// Run a function from its start, in a transaction of its own if it's a
    /// query or a mutation.
    pub fn call(self: &Arc<Self>, asked: Asked) -> BoxFuture<'static, ApiResult<Answered>> {
        let engine = self.clone();
        Box::pin(async move { engine.start(asked).await })
    }

    async fn start(self: Arc<Self>, asked: Asked) -> ApiResult<Answered> {
        if asked.depth > MOST_DEEP {
            return Err(bad("Functions call each other too deeply here."));
        }
        let began = Instant::now();
        // Which kind it is decides how it runs. What we knew last will do for
        // those with a transaction, which look again inside it.
        let known = self.deployed.lock().await.clone().filter(|known| {
            asked.request.is_none()
                && known
                    .function(&asked.name)
                    .is_ok_and(|one| one.kind != Kind::Action)
        });
        let deployed = match known {
            Some(known) => known,
            None => {
                let mut connection = self.owner.connect().await?;
                self.current(&mut connection).await?
            }
        };
        let kind = if asked.request.is_some() {
            Kind::Action
        } else {
            let function = deployed.function(&asked.name)?;
            if asked.stranger && !function.public {
                return Err(super::no_function(&asked.name));
            }
            if asked.source == Source::Live && function.kind != Kind::Query {
                return Err(bad(format!(
                    "Only a query can be watched, and {} is {} {}.",
                    asked.name,
                    if function.kind == Kind::Action {
                        "an"
                    } else {
                        "a"
                    },
                    function.kind.name()
                )));
            }
            function.kind
        };
        let mut gathered = Gathered::default();
        let done = if kind == Kind::Action {
            self.act(&deployed, &asked, &mut gathered).await
        } else {
            self.transact(kind, &asked, &mut gathered).await
        };
        let (done, error) = match done {
            Ok(value) => (Ok(value), None),
            Err(Failure::Threw(problem)) => {
                let (error, log) = told(&asked, *problem);
                (Err(error), Some(log))
            }
            Err(Failure::Refused(error)) => {
                let log = error.in_full();
                (Err(error), Some(log))
            }
        };
        // A page that's watching asks over and over: only what's worth seeing.
        if asked.source != Source::Live || error.is_some() || !gathered.lines.is_empty() {
            self.log(Entry {
                function: asked.name.clone(),
                kind: kind.name(),
                source: asked.source,
                ms: began.elapsed().as_millis().try_into().unwrap_or(i32::MAX),
                error,
                lines: gathered.lines,
            });
        }
        if gathered.scheduled {
            self.keep();
        }
        Ok(Answered {
            value: done,
            reads: gathered.reads,
        })
    }

    async fn transact(
        &self,
        kind: Kind,
        asked: &Asked,
        gathered: &mut Gathered,
    ) -> Result<Value, Failure> {
        let _slot = self.slots.acquire().await.map_err(anyhow::Error::from)?;
        let mut connection = self.owner.connect().await?;
        for attempt in 1.. {
            *gathered = Gathered::default();
            // Only those that change something can be in each other's way.
            let turn = match kind {
                Kind::Mutation => Some(self.turn_of(attempt).await),
                _ => None,
            };
            match self.once(kind, asked, &mut connection, gathered).await {
                Err(Failure::Refused(ApiError::Again)) if attempt < TRIES => {
                    // A little apart, so the same two don't meet again.
                    let spread = u64::from(std::process::id().wrapping_mul(attempt) % 7);
                    let wait = (1 << attempt.min(6)) + spread;
                    drop(turn);
                    tokio::time::sleep(Duration::from_millis(wait)).await;
                }
                done => return done,
            }
        }
        Err(ApiError::Again.into())
    }

    async fn once(
        &self,
        kind: Kind,
        asked: &Asked,
        connection: &mut PgConnection,
        gathered: &mut Gathered,
    ) -> Result<Value, Failure> {
        let mut transaction = connection
            .begin_with(match kind {
                Kind::Query => "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY",
                _ => "BEGIN ISOLATION LEVEL SERIALIZABLE",
            })
            .await
            .map_err(ApiError::from)?;
        let deployed = self.current(&mut transaction).await?;
        let function = deployed.function(&asked.name)?;
        if asked.stranger && !function.public {
            return Err(super::no_function(&asked.name).into());
        }
        if function.kind != kind {
            return Err(ApiError::Unavailable("It was deployed just now. Try again.").into());
        }
        let until = Instant::now() + QUICK;
        let value = self
            .inside(&deployed, kind, asked, &mut transaction, gathered, until)
            .await?;
        // A query has nothing to save, so nobody waits for its end.
        if kind != Kind::Query {
            transaction.commit().await.map_err(ApiError::from)?;
        }
        Ok(value)
    }

    /// A mutation that's part of a transaction somebody else began and ends.
    pub(super) async fn run_job(
        &self,
        asked: &Asked,
        connection: &mut PgConnection,
    ) -> (Result<Value, Failure>, Entry) {
        let began = Instant::now();
        let mut gathered = Gathered::default();
        let done = async {
            let deployed = self.current(connection).await?;
            let until = Instant::now() + QUICK;
            self.inside(
                &deployed,
                Kind::Mutation,
                asked,
                connection,
                &mut gathered,
                until,
            )
            .await
        }
        .await;
        let error = match &done {
            Ok(_) => None,
            Err(Failure::Threw(problem)) => Some(told(asked, *problem.clone()).1),
            Err(Failure::Refused(error)) => Some(error.in_full()),
        };
        let entry = Entry {
            function: asked.name.clone(),
            kind: "mutation",
            source: asked.source,
            ms: began.elapsed().as_millis().try_into().unwrap_or(i32::MAX),
            error,
            lines: gathered.lines,
        };
        (done, entry)
    }

    /// The function itself, with everything it asks done on this connection.
    fn inside<'a>(
        &'a self,
        deployed: &'a Arc<Deployed>,
        kind: Kind,
        asked: &'a Asked,
        connection: &'a mut PgConnection,
        gathered: &'a mut Gathered,
        until: Instant,
    ) -> BoxFuture<'a, Result<Value, Failure>> {
        Box::pin(async move {
            let sandbox = deployed.sandbox(&self.shared.runner, kind).await?;
            let mut call = sandbox.call(self.told(deployed, kind, asked));
            let answerer = call.answerer();
            loop {
                let heard = timeout_at(until, call.hear()).await.map_err(|_| {
                    ApiError::Unavailable("The function took longer than 10 seconds.")
                })??;
                let (op, does, given) = match heard {
                    Heard::Done(value) => return Ok(value),
                    Heard::Threw(problem) => return Err(Failure::Threw(Box::new(problem))),
                    Heard::Log { level, text } => {
                        gathered.lines.push(json!({ "level": level, "text": text }));
                        continue;
                    }
                    Heard::Ask { op, does, given } => (op, does, given),
                };
                gathered.asked += 1;
                if gathered.asked > MOST_ASKED {
                    return Err(bad(format!(
                        "One run may ask the database for {MOST_ASKED} things. Ask for more at once."
                    ))
                    .into());
                }
                let answer = if let Some(why) = &gathered.broken {
                    Err(bad(why.clone()))
                } else {
                    let place = Place {
                        deployed,
                        kind,
                        asked,
                        until,
                    };
                    match self
                        .perform(&place, &does, given, connection, gathered)
                        .await
                    {
                        // The whole transaction has to begin again.
                        Err(Failure::Refused(ApiError::Again)) => {
                            return Err(ApiError::Again.into());
                        }
                        Err(Failure::Refused(error)) => Err(error),
                        Err(Failure::Threw(problem)) => Err(told(asked, *problem).0),
                        Ok(value) => Ok(value),
                    }
                };
                answerer.answer(op, answer);
            }
        })
    }

    fn told(&self, deployed: &Deployed, kind: Kind, asked: &Asked) -> Value {
        json!({
            "args": asked.args,
            "auth": asked.auth,
            "kind": kind,
            "name": asked.name,
            "request": asked.request,
            "variables": *deployed.variables,
        })
    }

    async fn perform(
        &self,
        place: &Place<'_>,
        does: &str,
        value: Value,
        connection: &mut PgConnection,
        gathered: &mut Gathered,
    ) -> Result<Value, Failure> {
        let reading = place.kind == Kind::Query;
        let changes = match does {
            "db" => value["method"] != "GET",
            "schedule" | "cancel" => true,
            _ => false,
        };
        if reading && changes {
            return Err(ApiError::Forbidden(
                "A query only reads. To change something, make it a mutation.".into(),
            )
            .into());
        }
        if reading {
            let done = self.do_it(place, does, value, connection, gathered).await;
            if let Err(Failure::Refused(error)) = &done
                && run(connection, "SELECT 1").await.is_err()
            {
                gathered.broken = Some(error.to_string());
            }
            return done;
        }
        // Undone on its own if it goes wrong, so the function can go on.
        // The last step is let go together with the start of the next.
        let depth = place.asked.depth;
        let mark = format!("step_{depth}");
        let last = if gathered.marks.contains(&depth) {
            format!("RELEASE SAVEPOINT {mark}; ")
        } else {
            String::new()
        };
        run(connection, &format!("{last}SAVEPOINT {mark}")).await?;
        gathered.marks.retain(|other| *other < depth);
        gathered.marks.push(depth);
        let done = self.do_it(place, does, value, connection, gathered).await;
        match &done {
            Err(Failure::Refused(ApiError::Again)) => {}
            Err(_) => {
                run(connection, &format!("ROLLBACK TO SAVEPOINT {mark}")).await?;
                gathered.marks.retain(|other| *other <= depth);
            }
            Ok(_) => {}
        }
        done
    }

    async fn do_it(
        &self,
        place: &Place<'_>,
        does: &str,
        value: Value,
        connection: &mut PgConnection,
        gathered: &mut Gathered,
    ) -> Result<Value, Failure> {
        match does {
            "db" => {
                let Database {
                    method,
                    path,
                    query,
                    body,
                } = given(value)?;
                let method = Method::from_bytes(method.as_bytes()).map_err(anyhow::Error::from)?;
                let done = work::any(&self.owner, connection, &method, &path, &query, body).await?;
                gathered.reads.extend(done.reads);
                if done.status == StatusCode::NOT_FOUND {
                    return Err(ApiError::NotFound(done.answer).into());
                }
                Ok(serde_json::from_str(&done.answer).map_err(anyhow::Error::from)?)
            }
            "sql" => {
                let Sql { text, values } = given(value)?;
                Ok(sql(connection, place.kind, &text, &values, &mut gathered.reads).await?)
            }
            "run" => {
                let Named { name, args } = given(value)?;
                let kind = place.deployed.function(&name)?.kind;
                if kind == Kind::Action || (place.kind == Kind::Query && kind != Kind::Query) {
                    return Err(bad(format!(
                        "A {} can't run {name}, which is {} {}.",
                        place.kind.name(),
                        if kind == Kind::Action { "an" } else { "a" },
                        kind.name()
                    ))
                    .into());
                }
                let inner = Asked {
                    name,
                    args,
                    source: Source::Function,
                    depth: place.asked.depth + 1,
                    ..place.asked.clone()
                };
                if inner.depth > MOST_DEEP {
                    return Err(bad("Functions call each other too deeply here.").into());
                }
                self.inside(
                    place.deployed,
                    kind,
                    &inner,
                    connection,
                    gathered,
                    place.until,
                )
                .await
            }
            "schedule" => {
                gathered.scheduled = true;
                Ok(schedule(connection, place.deployed, given(value)?).await?)
            }
            "cancel" => Ok(cancel(connection, &value).await?),
            _ => Err(bad(format!("{does} only works in an action.")).into()),
        }
    }

    async fn act(
        self: &Arc<Self>,
        deployed: &Arc<Deployed>,
        asked: &Asked,
        gathered: &mut Gathered,
    ) -> Result<Value, Failure> {
        let sandbox = deployed.sandbox(&self.shared.runner, Kind::Action).await?;
        let mut call = sandbox.call(self.told(deployed, Kind::Action, asked));
        let answerer = call.answerer();
        let until = Instant::now() + ACTION;
        let streams = Arc::new(Streams::default());
        // Several at once; whatever is left ends with the action.
        let mut under_way = JoinSet::new();
        loop {
            while under_way.try_join_next().is_some() {}
            let heard = timeout_at(until, call.hear())
                .await
                .map_err(|_| ApiError::Unavailable("The action took longer than 10 minutes."))??;
            match heard {
                Heard::Done(value) => return Ok(value),
                Heard::Threw(problem) => return Err(Failure::Threw(Box::new(problem))),
                Heard::Log { level, text } => {
                    if gathered.lines.len() < 1024 {
                        gathered.lines.push(json!({ "level": level, "text": text }));
                    }
                }
                Heard::Ask { op, does, given } => {
                    let engine = self.clone();
                    let deployed = deployed.clone();
                    let asked = asked.clone();
                    let streams = streams.clone();
                    let answerer = answerer.clone();
                    under_way.spawn(async move {
                        let answer = engine.help(&deployed, &asked, &streams, &does, given).await;
                        answerer.answer(op, answer);
                    });
                }
            }
        }
    }

    /// What an action asked for.
    async fn help(
        self: &Arc<Self>,
        deployed: &Deployed,
        asked: &Asked,
        streams: &Streams,
        does: &str,
        value: Value,
    ) -> ApiResult<Value> {
        match does {
            "fetch" => streams.fetch(&self.shared.outside, value).await,
            "fetch_read" => streams.read(&value).await,
            "fetch_close" => {
                streams.close(&value).await;
                Ok(Value::Null)
            }
            "run" => {
                let Named { name, args } = given(value)?;
                let done = self
                    .call(Asked {
                        name,
                        args,
                        auth: asked.auth.clone(),
                        stranger: false,
                        source: Source::Function,
                        request: None,
                        depth: asked.depth + 1,
                    })
                    .await?;
                done.value
            }
            "schedule" => {
                let mut connection = self.owner.connect().await?;
                let id = schedule(&mut connection, deployed, given(value)?).await?;
                self.keep();
                Ok(id)
            }
            "cancel" => cancel(&mut *self.owner.connect().await?, &value).await,
            // Each on its own, as nothing may stay open while it waits for others.
            "db" => {
                let Database {
                    method,
                    path,
                    query,
                    body,
                } = given(value)?;
                let method = Method::from_bytes(method.as_bytes()).map_err(anyhow::Error::from)?;
                let mut connection = self.owner.connect().await?;
                let mut transaction = connection.begin().await?;
                let done =
                    work::any(&self.owner, &mut transaction, &method, &path, &query, body).await?;
                if done.status == StatusCode::NOT_FOUND {
                    return Err(ApiError::NotFound(done.answer));
                }
                transaction.commit().await?;
                Ok(serde_json::from_str(&done.answer).map_err(anyhow::Error::from)?)
            }
            "sql" => {
                let Sql { text, values } = given(value)?;
                let mut connection = self.owner.connect().await?;
                let mut transaction = connection.begin().await?;
                let rows = sql(
                    &mut transaction,
                    Kind::Action,
                    &text,
                    &values,
                    &mut Vec::new(),
                )
                .await?;
                transaction.commit().await?;
                Ok(rows)
            }
            _ => Err(bad(format!("There's nothing called {does}."))),
        }
    }
}

struct Place<'a> {
    deployed: &'a Arc<Deployed>,
    kind: Kind,
    asked: &'a Asked,
    until: Instant,
}

pub enum Failure {
    Threw(Box<Problem>),
    Refused(ApiError),
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        Self::Refused(error)
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        Self::Refused(error.into())
    }
}

/// Only for SQL that's all our own: it may be several statements in one.
async fn run(connection: &mut PgConnection, sql: &str) -> ApiResult<()> {
    connection.execute(sql).await?;
    Ok(())
}

async fn schedule(
    connection: &mut PgConnection,
    deployed: &Deployed,
    Scheduled { name, args, at }: Scheduled,
) -> ApiResult<Value> {
    if deployed.function(&name)?.kind == Kind::Query {
        return Err(bad(format!(
            "{name} is a query, which has nothing to do later."
        )));
    }
    let args = args.to_string();
    if args.len() > MOST_ARGS {
        return Err(bad("What you schedule takes at most 1 MB."));
    }
    let latest = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        + MOST_AHEAD;
    if !at.is_finite() || at / 1000.0 > latest.as_secs_f64() {
        return Err(bad("Schedule it for some time in the next 5 years."));
    }
    let id: String = sqlx::query_scalar(
        "INSERT INTO _mv.jobs (function, args, run_at) \
         VALUES ($1, $2::text::jsonb, to_timestamp($3 / 1000.0)) RETURNING id",
    )
    .bind(name)
    .bind(args)
    .bind(at)
    .fetch_one(connection)
    .await?;
    Ok(json!(id))
}

pub(super) async fn cancel(connection: &mut PgConnection, given: &Value) -> ApiResult<Value> {
    sqlx::query(
        "UPDATE _mv.jobs SET state = 'cancelled', finished_at = clock_timestamp() \
         WHERE id = $1 AND state = 'waiting'",
    )
    .bind(given["id"].as_str().unwrap_or_default())
    .execute(connection)
    .await?;
    Ok(Value::Null)
}

/// A value as Postgres reads it in SQL, its type left for Postgres to tell.
fn literal(value: &Value) -> ApiResult<String> {
    let quoted = |text: &str| {
        if text.contains('\0') {
            return Err(bad("Postgres can't keep the character \\0"));
        }
        // Said outright, so a backslash means the same whatever is set.
        Ok(format!(
            "E'{}'",
            text.replace('\\', "\\\\").replace('\'', "''")
        ))
    };
    Ok(match value {
        Value::Null => "NULL".into(),
        Value::Bool(yes) => yes.to_string(),
        // In brackets, or a minus before a negative number starts a comment.
        Value::Number(number) => format!("({number})"),
        Value::String(text) => quoted(text)?,
        other => format!("{}::jsonb", quoted(&other.to_string())?),
    })
}

/// SQL of their own. Reading in a query also tells which tables it read.
async fn sql(
    connection: &mut PgConnection,
    kind: Kind,
    text: &[String],
    values: &[Value],
    reads: &mut Vec<Read>,
) -> ApiResult<Value> {
    if text.len() != values.len() + 1 {
        return Err(bad("Write it as ctx.db.sql`…`"));
    }
    let mut sql = text[0].clone();
    for (value, after) in values.iter().zip(&text[1..]) {
        sql.push_str(&literal(value)?);
        sql.push_str(after);
    }
    let sql = sql.trim().trim_end_matches(';').to_string();
    let word: String = sql
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect::<String>()
        .to_ascii_lowercase();
    let whole = match word.as_str() {
        "select" | "with" | "values" | "table" => {
            if kind == Kind::Query {
                reads.extend(read_by(connection, &sql).await);
            }
            format!(
                "SELECT row_to_json(r)::text FROM (\n{sql}\n) r LIMIT {}",
                MOST_ROWS + 1
            )
        }
        "insert" | "update" | "delete" | "merge" if kind == Kind::Query => {
            return Err(ApiError::Forbidden(
                "A query only reads. To change something, make it a mutation.".into(),
            ));
        }
        "insert" | "update" | "delete" | "merge" => {
            if !sql.to_ascii_lowercase().contains("returning") {
                // Prepared, which takes one statement and never a second.
                sqlx::query(&sql)
                    .persistent(false)
                    .execute(connection)
                    .await?;
                return Ok(json!([]));
            }
            format!("WITH r AS (\n{sql}\n) SELECT row_to_json(r)::text FROM r")
        }
        _ => {
            return Err(bad(
                "Functions read and change rows. Make tables and the like in the SQL editor.",
            ));
        }
    };
    let rows = sqlx::query(&whole)
        .persistent(false)
        .fetch_all(connection)
        .await?;
    if rows.len() > MOST_ROWS {
        return Err(bad(format!(
            "That's more than {MOST_ROWS} rows. Add a LIMIT."
        )));
    }
    rows.iter()
        .map(|row| {
            let text: String = row.try_get(0)?;
            Ok(serde_json::from_str(&text).map_err(anyhow::Error::from)?)
        })
        .collect::<ApiResult<Vec<Value>>>()
        .map(Value::from)
}

/// The tables a piece of SQL reads, from how Postgres means to run it.
async fn read_by(connection: &mut PgConnection, sql: &str) -> Vec<Read> {
    let explain = format!("EXPLAIN (VERBOSE, FORMAT JSON) {sql}");
    // A mistake in it comes out when it's run, just after.
    let _ = run(connection, "SAVEPOINT plan").await;
    let plan: Result<Value, _> = sqlx::query_scalar(&explain)
        .persistent(false)
        .fetch_one(&mut *connection)
        .await;
    let after = if plan.is_ok() {
        "RELEASE SAVEPOINT plan"
    } else {
        "ROLLBACK TO SAVEPOINT plan"
    };
    let _ = run(connection, after).await;
    let mut reads = Vec::new();
    match plan {
        Ok(plan) => tables_in(&plan, &mut reads),
        Err(_) => reads.push(Read::Anything),
    }
    reads
}

fn tables_in(plan: &Value, reads: &mut Vec<Read>) {
    match plan {
        Value::Array(list) => list.iter().for_each(|one| tables_in(one, reads)),
        Value::Object(fields) => {
            if let Some(name) = fields.get("Relation Name").and_then(Value::as_str) {
                reads.push(match fields.get("Schema").and_then(Value::as_str) {
                    Some("public") => Read::Table {
                        name: name.to_string(),
                        exact: Vec::new(),
                    },
                    _ => Read::Anything,
                });
            } else if fields.contains_key("Function Name") {
                reads.push(Read::Anything);
            }
            for inside in fields.values() {
                tables_in(inside, reads);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_stay_values() {
        for (value, expected) in [
            (json!("it's"), "E'it''s'"),
            (json!("\\'; DROP TABLE x --"), "E'\\\\''; DROP TABLE x --'"),
            (json!(-1), "(-1)"),
            (json!(null), "NULL"),
            (json!(["a'b"]), "E'[\"a''b\"]'::jsonb"),
        ] {
            assert_eq!(literal(&value).unwrap(), expected);
        }
        assert!(literal(&json!("a\0b")).is_err());
    }
}
