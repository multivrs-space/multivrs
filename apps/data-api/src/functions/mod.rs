//! A database's functions: code of the customer's own that runs beside their
//! data. What's deployed is kept in their database, so backups, copies and
//! moves take it along. It runs in a sandbox and asks us for everything.

mod call;
mod deploy;
mod jobs;
mod outside;
pub mod routes;
pub mod sandbox;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use tokio::sync::{
    Mutex as AsyncMutex, Notify, RwLock, RwLockReadGuard, RwLockWriteGuard, Semaphore, mpsc,
};

pub use call::{Asked, Source};

use crate::access::Caller;
use crate::databases::{Access, Database};
use crate::documents::Search;
use crate::error::{ApiError, ApiResult};
use outside::Outside;
use sandbox::{NotStarted, Runner, Sandbox, Size};

/// Transactions of functions open at once in one database: fewer than our
/// connections to it, so ordinary requests still get through.
const MOST_OPEN: usize = 4;
/// How often a mutation tries beside the others before it goes alone.
const SHARED_TRIES: u32 = 3;
/// How long an unused sandbox is kept, ready for the next call.
const KEEP_IDLE: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Query,
    Mutation,
    Action,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Query => "query",
            Self::Mutation => "mutation",
            Self::Action => "action",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Function {
    pub name: String,
    pub kind: Kind,
    pub public: bool,
    pub args: Value,
    /// How often to try again when it's a job and fails.
    #[serde(default)]
    pub retries: i32,
    /// What makes it run by itself: the clock, a request or a change.
    #[serde(default)]
    pub starts: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CronJob {
    pub name: String,
    pub every: Value,
    pub run: String,
    pub args: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CollectionPlan {
    pub name: String,
    pub indexes: Vec<Vec<String>>,
    pub schema: Value,
    #[serde(default)]
    pub search: Search,
}

/// A function that runs when a table's rows or a collection's documents change.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct OnChange {
    pub of: Of,
    pub name: String,
    pub when: Vec<When>,
    pub run: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Of {
    Table,
    Documents,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum When {
    Insert,
    Update,
    Delete,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Route {
    pub method: String,
    pub path: String,
}

/// What the code says it has.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Manifest {
    pub version: u32,
    pub functions: Vec<Function>,
    pub routes: Vec<Route>,
    #[serde(default)]
    pub changes: Vec<OnChange>,
    pub crons: Vec<CronJob>,
    pub collections: Vec<CollectionPlan>,
}

/// The code that's running now, and its sandboxes.
pub struct Deployed {
    pub id: i64,
    revision: i64,
    code: String,
    functions: HashMap<String, Function>,
    variables: Arc<BTreeMap<String, String>>,
    /// Whether changes to rows start any of them.
    follows_changes: bool,
    quick: AsyncMutex<Option<(Arc<Sandbox>, Instant)>>,
    actions: AsyncMutex<Option<(Arc<Sandbox>, Instant)>>,
}

impl Deployed {
    pub fn function(&self, name: &str) -> ApiResult<&Function> {
        self.functions.get(name).ok_or_else(|| no_function(name))
    }

    async fn sandbox(&self, runner: &Runner, kind: Kind) -> ApiResult<Arc<Sandbox>> {
        let (size, place) = match kind {
            Kind::Action => (Size::Actions, &self.actions),
            _ => (Size::Quick, &self.quick),
        };
        let mut place = place.lock().await;
        if let Some((sandbox, used)) = &mut *place
            && !sandbox.is_dead()
        {
            *used = Instant::now();
            return Ok(sandbox.clone());
        }
        let (sandbox, _) = Sandbox::start(runner, size, &self.code)
            .await
            .map_err(|error| match error {
                NotStarted::Code(problem) => ApiError::Function {
                    code: "function_failed".into(),
                    message: format!("Your files didn't load: {}", problem.message),
                    data: None,
                },
                NotStarted::Us(error) => {
                    tracing::warn!(?error, "no sandbox");
                    ApiError::Unavailable("Functions can't run right now. Try again shortly.")
                }
            })?;
        *place = Some((sandbox.clone(), Instant::now()));
        Ok(sandbox)
    }

    async fn let_go_of_idle(&self) {
        for place in [&self.quick, &self.actions] {
            let mut place = place.lock().await;
            if place
                .as_ref()
                .is_some_and(|(one, used)| one.is_idle() && used.elapsed() > KEEP_IDLE)
            {
                *place = None;
            }
        }
    }
}

fn no_function(name: &str) -> ApiError {
    ApiError::NotFound(format!("There's no function called {name}."))
}

/// What all databases' functions share.
pub struct Shared {
    runner: Runner,
    outside: Outside,
}

pub struct Engine {
    pub database: Arc<Database>,
    owner: Caller,
    shared: Arc<Shared>,
    deployed: AsyncMutex<Option<Arc<Deployed>>>,
    slots: Semaphore,
    /// Mutations share this, until one keeps losing to the others: then it
    /// has a turn alone.
    turns: RwLock<()>,
    /// Something was scheduled, or a deployment changed.
    wake: Notify,
    logs: mpsc::UnboundedSender<Entry>,
    /// Replaced by another, for instance because its login changed.
    retired: AtomicBool,
    keeping: AtomicBool,
    /// Places for scheduled actions, which can take long.
    acting: Arc<Semaphore>,
}

/// Held for as long as a mutation runs.
#[expect(dead_code, reason = "only held")]
enum Turn<'e> {
    Shared(RwLockReadGuard<'e, ()>),
    Alone(RwLockWriteGuard<'e, ()>),
}

/// One run of a function, for its owner to look at.
pub struct Entry {
    pub function: String,
    pub kind: &'static str,
    pub source: Source,
    pub ms: i32,
    pub error: Option<String>,
    pub lines: Vec<Value>,
}

impl Engine {
    /// The deployment that's active, read on the connection its functions
    /// are about to use.
    pub async fn current(&self, connection: &mut PgConnection) -> ApiResult<Arc<Deployed>> {
        let none = || ApiError::NotFound("This database has no functions yet.".into());
        let row = sqlx::query("SELECT deployment, revision FROM _mv.active")
            .fetch_optional(&mut *connection)
            .await
            .map_err(
                |error| match error.as_database_error().and_then(|e| e.code()) {
                    Some(code) if code == "42P01" || code == "3F000" => none(),
                    _ => error.into(),
                },
            )?
            .ok_or_else(none)?;
        let id: Option<i64> = row.try_get("deployment")?;
        let id = id.ok_or_else(none)?;
        let revision: i64 = row.try_get("revision")?;
        let mut deployed = self.deployed.lock().await;
        if let Some(now) = &*deployed
            && now.id == id
            && now.revision == revision
        {
            return Ok(now.clone());
        }
        let found = sqlx::query("SELECT code, manifest FROM _mv.deployments WHERE id = $1")
            .bind(id)
            .persistent(false)
            .fetch_one(&mut *connection)
            .await?;
        let manifest: Manifest =
            serde_json::from_value(found.try_get("manifest")?).map_err(anyhow::Error::from)?;
        let variables: Vec<(String, String)> =
            sqlx::query_as("SELECT name, value FROM _mv.variables")
                .persistent(false)
                .fetch_all(connection)
                .await?;
        let now = Arc::new(Deployed {
            id,
            revision,
            code: found.try_get("code")?,
            follows_changes: !manifest.changes.is_empty(),
            functions: manifest
                .functions
                .into_iter()
                .map(|one| (one.name.clone(), one))
                .collect(),
            variables: Arc::new(variables.into_iter().collect()),
            quick: AsyncMutex::default(),
            actions: AsyncMutex::default(),
        });
        *deployed = Some(now.clone());
        Ok(now)
    }

    /// A mutation's turn, alone once it has lost a few times.
    async fn turn_of(&self, attempt: u32) -> Turn<'_> {
        if attempt <= SHARED_TRIES {
            Turn::Shared(self.turns.read().await)
        } else {
            Turn::Alone(self.turns.write().await)
        }
    }

    fn log(&self, entry: Entry) {
        let _ = self.logs.send(entry);
    }

    pub fn is_retired(&self) -> bool {
        self.retired.load(Ordering::SeqCst)
    }

    /// Keep its schedule from now on.
    pub fn keep(self: &Arc<Self>) {
        if !self.keeping.swap(true, Ordering::SeqCst) {
            tokio::spawn(jobs::keep(self.clone()));
        }
        self.wake.notify_one();
    }

    /// Stop keeping it, unless something was scheduled this very moment.
    fn rest(self: &Arc<Self>) -> bool {
        self.keeping.store(false, Ordering::SeqCst);
        let woken = std::pin::pin!(self.wake.notified()).enable();
        // Woken, and nobody else has taken it up again: go on.
        !woken || self.keeping.swap(true, Ordering::SeqCst)
    }

    fn retire(&self) {
        self.retired.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }
}

/// Let go of what nobody uses, and keep every schedule there is: those of
/// before we started too, and of databases that moved since.
pub async fn look_after(state: Arc<crate::State>) {
    if state.engines.shared.is_none() {
        return;
    }
    let mut known: HashSet<String> = HashSet::new();
    for round in 0_u32.. {
        // Often at first, as the dashboard may not be there yet.
        if round % 10 == 0 || known.is_empty() && round < 10 {
            match state.databases.with_functions().await {
                Ok(databases) => {
                    let now: HashSet<String> =
                        databases.iter().map(|one| one.login.id.clone()).collect();
                    for gone in known.difference(&now) {
                        if let Some(engine) = lock(&state.engines.all).remove(gone) {
                            engine.retire();
                        }
                    }
                    for database in &databases {
                        let moved = lock(&state.engines.all)
                            .get(&database.login.id)
                            .is_none_or(|one| one.database.login != database.login);
                        if (moved || !known.contains(&database.login.id))
                            && let Ok(engine) = state.engines.of(database)
                        {
                            engine.keep();
                        }
                    }
                    known = now;
                }
                Err(error) => tracing::warn!(?error, "schedules may be late"),
            }
        }
        let engines: Vec<_> = lock(&state.engines.all).values().cloned().collect();
        for engine in engines {
            let deployed = engine.deployed.lock().await.clone();
            if let Some(deployed) = deployed {
                deployed.let_go_of_idle().await;
            }
        }
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Every database's functions.
pub struct Engines {
    shared: Option<Arc<Shared>>,
    all: Mutex<HashMap<String, Arc<Engine>>>,
}

impl Engines {
    pub fn new(config: &crate::config::Config) -> anyhow::Result<Self> {
        let shared = match Runner::new(config)? {
            Some(runner) => Some(Arc::new(Shared {
                runner,
                outside: Outside::new(config.allow_local_issuers)?,
            })),
            None => None,
        };
        Ok(Self {
            shared,
            all: Mutex::default(),
        })
    }

    pub fn of(&self, database: &Arc<Database>) -> ApiResult<Arc<Engine>> {
        let shared = self
            .shared
            .as_ref()
            .ok_or(ApiError::Unavailable("Functions aren't available here."))?;
        let mut all = lock(&self.all);
        if let Some(engine) = all.get(&database.login.id)
            && engine.database.login == database.login
        {
            return Ok(engine.clone());
        }
        let (logs, writing) = mpsc::unbounded_channel();
        tokio::spawn(write_logs(database.clone(), writing));
        let engine = Arc::new(Engine {
            owner: Caller {
                access: Access::Secret,
                database: database.clone(),
                claims: Value::Null,
            },
            database: database.clone(),
            shared: shared.clone(),
            deployed: AsyncMutex::default(),
            slots: Semaphore::new(MOST_OPEN),
            turns: RwLock::new(()),
            wake: Notify::new(),
            logs,
            retired: AtomicBool::new(false),
            keeping: AtomicBool::new(false),
            acting: Arc::new(Semaphore::new(jobs::ACTIONS_AT_ONCE)),
        });
        if let Some(old) = all.insert(database.login.id.clone(), engine.clone()) {
            old.retire();
            if old.keeping.load(Ordering::SeqCst) {
                engine.keep();
            }
        }
        Ok(engine)
    }
}

/// Several at a time, so a busy function doesn't write one row per call.
async fn write_logs(database: Arc<Database>, mut entries: mpsc::UnboundedReceiver<Entry>) {
    let mut some = Vec::new();
    while entries.recv_many(&mut some, 500).await > 0 {
        let rows: Vec<Value> = some
            .drain(..)
            .map(|one| {
                json!({
                    "function": one.function,
                    "kind": one.kind,
                    "source": one.source.name(),
                    "ms": one.ms,
                    "error": one.error,
                    "lines": one.lines,
                })
            })
            .collect();
        let done = sqlx::query(
            "INSERT INTO _mv.function_logs (at, function, kind, source, ms, error, lines) \
             SELECT clock_timestamp(), r.function, r.kind, r.source, r.ms, r.error, r.lines \
             FROM jsonb_to_recordset($1::text::jsonb) \
               AS r(function text, kind text, source text, ms int, error text, lines jsonb)",
        )
        // Postgres can't keep this one character.
        .bind(Value::from(rows).to_string().replace("\\u0000", ""))
        .persistent(false)
        .execute(&database.pool)
        .await;
        if let Err(error) = done {
            tracing::warn!(?error, "functions' logs weren't kept");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}
