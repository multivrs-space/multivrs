//! Which questions are being watched in each database, and which of them a
//! change could matter to. Nobody is ever sent a change itself: the question
//! is asked again, as the person who asked it.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::Value;
use sqlx::Row;
use tokio::sync::{Mutex as AsyncMutex, Notify, OnceCell, Semaphore, mpsc};
use tokio::time::Instant;

use crate::access::{Caller, bind_scalar};
use crate::databases::{Database, Login};
use crate::documents::{self, Field, Filter, Find};
use crate::error::{ApiError, ApiResult};
use crate::query::{Exact, Table};
use crate::replication::{Cell, Commit, Follower, PUBLICATION, Relation, Rows, Values};
use crate::routes::params;

/// People watching one database at once, on this copy of the service.
const MOST_CONNECTIONS: usize = 2_000;
/// How long we go on following a database nobody is watching.
const LINGER: Duration = Duration::from_secs(60);
const TICK: Duration = Duration::from_secs(5);
/// Questions asked again at once, one fewer than a database's connections, so
/// a busy table never keeps ordinary requests out.
const MOST_ASKING: usize = 2;
const MOST_ANSWERS: usize = 2_000;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What somebody is watching.
#[derive(Debug)]
pub enum Question {
    Table { name: String, query: String },
    Collection { find: Find, query: String },
}

impl Question {
    fn place(&self) -> (&str, &str) {
        match self {
            Self::Table { name, .. } => ("public", name),
            Self::Collection { .. } => ("_mv", "documents"),
        }
    }

    /// The same for everyone who asks the same.
    fn key(&self, caller: &Caller) -> String {
        let who = if caller.is_owner() {
            "owner".into()
        } else {
            caller.claims.to_string()
        };
        match self {
            Self::Table { name, query } => format!("t {name}\n{query}\n{who}"),
            Self::Collection { find, query } => format!("d {}\n{query}\n{who}", find.collection),
        }
    }
}

pub struct Answer {
    pub rows: Vec<String>,
    narrow: Narrow,
}

/// What a row has to hold to be in the answer, learnt from asking.
#[derive(Clone, Default)]
struct Narrow {
    columns: Vec<Exact>,
    owner: Option<Filter>,
}

struct Watcher {
    question: Arc<Question>,
    narrow: Narrow,
    signal: Arc<Signal>,
}

/// Set when a question has to be asked again.
pub struct Signal {
    pub stale: AtomicBool,
    pub wake: Arc<Notify>,
}

impl Signal {
    pub fn raise(&self) {
        self.stale.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }
}

#[derive(Default)]
struct Watchers {
    running: bool,
    last: u64,
    all: HashMap<u64, Watcher>,
}

type Asked = (u64, Arc<OnceCell<Arc<Answer>>>);

pub struct Live {
    database: Arc<Database>,
    database_ca: Option<String>,
    watchers: Mutex<Watchers>,
    connections: AtomicUsize,
    /// Goes up with every change, so an answer from before one isn't reused.
    changes: AtomicU64,
    following: AtomicBool,
    /// The tables whose changes we hear of.
    published: Mutex<HashSet<(String, String)>>,
    answers: AsyncMutex<HashMap<String, Asked>>,
    asking: Semaphore,
}

#[derive(Default)]
pub struct Lives(Mutex<HashMap<String, Arc<Live>>>);

impl Lives {
    pub fn of(&self, database: &Arc<Database>, database_ca: Option<&str>) -> Arc<Live> {
        let mut lives = lock(&self.0);
        lives.retain(|_, live| {
            Arc::strong_count(live) > 1 || live.connections.load(Ordering::SeqCst) > 0
        });
        if let Some(live) = lives.get(&database.login.id)
            && live.database.login == database.login
        {
            return live.clone();
        }
        let live = Arc::new(Live {
            database: database.clone(),
            database_ca: database_ca.map(str::to_string),
            watchers: Mutex::default(),
            connections: AtomicUsize::new(0),
            changes: AtomicU64::new(0),
            following: AtomicBool::new(false),
            published: Mutex::default(),
            answers: AsyncMutex::default(),
            asking: Semaphore::new(MOST_ASKING),
        });
        lives.insert(database.login.id.clone(), live.clone());
        live
    }
}

/// One person's connection, counted until it's dropped.
pub struct Seat(Arc<Live>);

impl Drop for Seat {
    fn drop(&mut self) {
        self.0.connections.fetch_sub(1, Ordering::SeqCst);
    }
}

/// A question being watched, until it's dropped.
pub struct Watch {
    live: Arc<Live>,
    id: u64,
    pub question: Arc<Question>,
    pub signal: Arc<Signal>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        lock(&self.live.watchers).all.remove(&self.id);
    }
}

impl Live {
    pub fn login(&self) -> &Login {
        &self.database.login
    }

    pub fn sit(self: &Arc<Self>) -> ApiResult<Seat> {
        let taken = self.connections.fetch_add(1, Ordering::SeqCst);
        let seat = Seat(self.clone());
        if taken >= MOST_CONNECTIONS {
            return Err(ApiError::TooManyRequests);
        }
        Ok(seat)
    }

    /// Start watching. The first answer is still to be asked for, so nothing
    /// that changes in between is missed.
    pub async fn watch(
        self: &Arc<Self>,
        question: Question,
        wake: Arc<Notify>,
    ) -> ApiResult<Watch> {
        self.check_published(&question).await?;
        let question = Arc::new(question);
        let signal = Arc::new(Signal {
            stale: AtomicBool::new(true),
            wake,
        });
        let mut watchers = lock(&self.watchers);
        watchers.last += 1;
        let id = watchers.last;
        watchers.all.insert(
            id,
            Watcher {
                question: question.clone(),
                narrow: Narrow::default(),
                signal: signal.clone(),
            },
        );
        if !watchers.running {
            watchers.running = true;
            tokio::spawn(self.clone().follow());
        }
        drop(watchers);
        Ok(Watch {
            live: self.clone(),
            id,
            question,
            signal,
        })
    }

    async fn check_published(&self, question: &Question) -> ApiResult<()> {
        let (schema, name) = question.place();
        let place = (schema.to_string(), name.to_string());
        if lock(&self.published).contains(&place) {
            return Ok(());
        }
        self.read_published().await?;
        if self.login().live.is_some() && lock(&self.published).contains(&place) {
            return Ok(());
        }
        Err(ApiError::NotFound(match question {
            Question::Table { name, .. } => format!(
                "Live updates are off for {name}. Turn them on, on the database's API page."
            ),
            Question::Collection { .. } => {
                "Live updates are off for documents. Turn them on, on the database's API page."
                    .into()
            }
        }))
    }

    async fn read_published(&self) -> ApiResult<()> {
        let tables: Vec<(String, String)> = sqlx::query_as(
            "SELECT schemaname::text, tablename::text FROM pg_publication_tables WHERE pubname = $1",
        )
        .bind(PUBLICATION)
        .persistent(false)
        .fetch_all(&self.database.pool)
        .await?;
        *lock(&self.published) = tables.into_iter().collect();
        Ok(())
    }

    /// The answer as this person may see it now. People who ask the very same
    /// share one.
    pub async fn ask(&self, caller: &Caller, watch: &Watch) -> ApiResult<Arc<Answer>> {
        // Until we have the answer, any change could matter to it.
        self.narrow(watch.id, Narrow::default());
        self.check_published(&watch.question).await?;
        let answer = if self.following.load(Ordering::SeqCst) {
            let now = self.changes.load(Ordering::SeqCst);
            let cell = {
                let mut answers = self.answers.lock().await;
                if answers.len() >= MOST_ANSWERS {
                    answers.retain(|_, (at, _)| *at == now);
                }
                if answers.len() >= MOST_ANSWERS {
                    answers.clear();
                }
                let asked = answers
                    .entry(watch.question.key(caller))
                    .or_insert_with(|| (now, Arc::default()));
                if asked.0 != now {
                    *asked = (now, Arc::default());
                }
                asked.1.clone()
            };
            cell.get_or_try_init(|| self.ask_database(caller, &watch.question))
                .await?
                .clone()
        } else {
            self.ask_database(caller, &watch.question).await?
        };
        self.narrow(watch.id, answer.narrow.clone());
        Ok(answer)
    }

    async fn ask_database(&self, caller: &Caller, question: &Question) -> ApiResult<Arc<Answer>> {
        let _turn = self.asking.acquire().await.map_err(anyhow::Error::from)?;
        ask(caller, question).await
    }

    fn narrow(&self, id: u64, narrow: Narrow) {
        if let Some(watcher) = lock(&self.watchers).all.get_mut(&id) {
            watcher.narrow = narrow;
        }
    }

    fn raise_all(&self) {
        self.changes.fetch_add(1, Ordering::SeqCst);
        for watcher in lock(&self.watchers).all.values() {
            watcher.signal.raise();
        }
    }

    /// Whoever watches something that's no longer live has to hear so.
    fn raise_unpublished(&self) {
        let published = lock(&self.published).clone();
        for watcher in lock(&self.watchers).all.values() {
            let (schema, name) = watcher.question.place();
            if !published.contains(&(schema.to_string(), name.to_string())) {
                watcher.signal.raise();
            }
        }
    }

    /// Read the database's changes for as long as somebody is watching.
    async fn follow(self: Arc<Self>) {
        let mut wait = Duration::from_secs(1);
        let mut empty_since = None;
        loop {
            let (sender, mut heard) = mpsc::channel::<Option<Commit>>(256);
            let live = self.clone();
            let mut reader = tokio::spawn(async move {
                let ca = live.database_ca.as_deref();
                let mut follower = Follower::start(live.login(), ca).await?;
                let _ = sender.send(None).await;
                loop {
                    let commit = follower.next().await?;
                    if sender.send(Some(commit)).await.is_err() {
                        return anyhow::Ok(());
                    }
                }
            });
            let mut tick = tokio::time::interval(TICK);
            loop {
                let mut news = Vec::new();
                tokio::select! {
                    count = heard.recv_many(&mut news, 256) => {
                        if count == 0 {
                            break;
                        }
                        for one in &news {
                            if one.is_none() {
                                self.following.store(true, Ordering::SeqCst);
                                wait = Duration::from_secs(1);
                                // Whatever changed while we were getting here.
                                self.raise_all();
                            }
                        }
                        let commits: Vec<Commit> = news.into_iter().flatten().collect();
                        self.pass_on(&commits).await;
                    }
                    _ = tick.tick() => {
                        if self.nobody(&mut empty_since) {
                            reader.abort();
                            self.following.store(false, Ordering::SeqCst);
                            return;
                        }
                        if self.read_published().await.is_ok() {
                            self.raise_unpublished();
                        }
                        if !self.following.load(Ordering::SeqCst) {
                            // Slower, but still right, until we're following.
                            self.raise_all();
                        }
                    }
                }
            }
            self.following.store(false, Ordering::SeqCst);
            let ended = (&mut reader).await;
            tracing::warn!(database = %self.login().id, ?ended, "stopped following");
            let again = Instant::now() + wait;
            while Instant::now() < again {
                tokio::time::sleep(wait.min(TICK)).await;
                if self.nobody(&mut empty_since) {
                    return;
                }
                self.raise_all();
            }
            wait = (wait * 2).min(Duration::from_secs(30));
        }
    }

    /// Whether it's been a while since anybody watched. If so we've stopped,
    /// and whoever watches next starts us again.
    fn nobody(&self, empty_since: &mut Option<Instant>) -> bool {
        let mut watchers = lock(&self.watchers);
        if !watchers.all.is_empty() {
            *empty_since = None;
            return false;
        }
        if empty_since.get_or_insert_with(Instant::now).elapsed() < LINGER {
            return false;
        }
        watchers.running = false;
        true
    }

    async fn pass_on(&self, commits: &[Commit]) {
        if commits.is_empty() {
            return;
        }
        // The log has a change a moment before other connections can see it.
        for _ in 0..200 {
            match self.all_visible(commits).await {
                Ok(false) => tokio::time::sleep(Duration::from_millis(5)).await,
                _ => break,
            }
        }
        self.changes.fetch_add(1, Ordering::SeqCst);
        let changed: Vec<Changed> = commits
            .iter()
            .flat_map(|commit| commit.tables.values())
            .map(|(relation, rows)| Changed::new(relation, rows))
            .collect();
        let mut watchers = lock(&self.watchers);
        for watcher in watchers.all.values_mut() {
            if changed.iter().any(|one| one.matters_to(watcher)) {
                watcher.signal.raise();
            }
        }
    }

    async fn all_visible(&self, commits: &[Commit]) -> ApiResult<bool> {
        let row = sqlx::query(
            "SELECT pg_snapshot_xmax(s)::text AS next, \
                    ARRAY(SELECT x::text FROM pg_snapshot_xip(s) x) AS running \
             FROM pg_current_snapshot() s",
        )
        .persistent(false)
        .fetch_one(&self.database.pool)
        .await?;
        // The log names transactions by the lower half of their number.
        let short = |text: String| text.parse::<u64>().unwrap_or_default() as u32;
        let next = short(row.try_get("next")?);
        let running: Vec<String> = row.try_get("running")?;
        let running: HashSet<u32> = running.into_iter().map(short).collect();
        Ok(commits.iter().all(|commit| {
            let id = commit.transaction;
            !running.contains(&id) && (id.wrapping_sub(next) as i32) < 0
        }))
    }
}

/// A table's changes, with documents already read.
enum Changed<'c> {
    Table(&'c Relation, &'c Rows),
    /// Each document before and after: its collection, id and body.
    Documents(Vec<Document>),
    AnyDocument,
    /// Rules or schema of these collections; none means all.
    Collections(Option<Vec<String>>),
}

struct Document {
    collection: String,
    id: String,
    body: Value,
}

impl<'c> Changed<'c> {
    fn new(relation: &'c Relation, rows: &'c Rows) -> Self {
        let text = |row: &Values, name: &str| -> Option<String> {
            let at = relation.columns.iter().position(|column| column == name)?;
            match row.get(at)? {
                Cell::Text(text) => Some(text.clone()),
                _ => None,
            }
        };
        match (relation.schema.as_str(), relation.name.as_str(), rows) {
            ("_mv", "documents", Rows::Any) => Self::AnyDocument,
            ("_mv", "documents", Rows::Each(list)) => {
                let documents: Option<Vec<Document>> = list
                    .iter()
                    .flat_map(|(before, after)| [before, after])
                    .flatten()
                    .map(|row| {
                        Some(Document {
                            collection: text(row, "collection")?,
                            id: text(row, "id")?,
                            body: serde_json::from_str(&text(row, "body")?).ok()?,
                        })
                    })
                    .collect();
                documents.map_or(Self::AnyDocument, Self::Documents)
            }
            ("_mv", "collections", Rows::Each(list)) => Self::Collections(
                list.iter()
                    .flat_map(|(before, after)| [before, after])
                    .flatten()
                    .map(|row| text(row, "name"))
                    .collect(),
            ),
            ("_mv", "collections", Rows::Any) => Self::Collections(None),
            _ => Self::Table(relation, rows),
        }
    }

    fn matters_to(&self, watcher: &mut Watcher) -> bool {
        match (self, &*watcher.question) {
            (Self::Table(relation, rows), Question::Table { name, .. }) => {
                relation.schema == "public"
                    && relation.name == *name
                    && match rows {
                        Rows::Any => true,
                        Rows::Each(list) => list
                            .iter()
                            .flat_map(|(before, after)| [before, after])
                            .flatten()
                            .any(|row| fits(relation, row, &watcher.narrow.columns)),
                    }
            }
            (Self::AnyDocument, Question::Collection { .. }) => true,
            (Self::Documents(list), Question::Collection { find, .. }) => list.iter().any(|one| {
                one.collection == find.collection
                    && find
                        .filters
                        .iter()
                        .chain(&watcher.narrow.owner)
                        .all(|filter| could_fit(filter, one))
            }),
            (Self::Collections(names), Question::Collection { find, .. }) => {
                let ours = names
                    .as_ref()
                    .is_none_or(|names| names.contains(&find.collection));
                if ours {
                    // Perhaps it's no longer only about their own documents.
                    watcher.narrow = Narrow::default();
                }
                ours
            }
            _ => false,
        }
    }
}

fn fits(relation: &Relation, row: &Values, exact: &[Exact]) -> bool {
    exact.iter().all(|wanted| {
        let at = relation
            .columns
            .iter()
            .position(|name| *name == wanted.column);
        match at.and_then(|at| row.get(at)) {
            Some(Cell::Text(text)) => *text == wanted.value,
            Some(Cell::Null) => false,
            // Not told, so it could.
            _ => true,
        }
    })
}

/// Whether a document could pass the filter. Only plain equality is decided
/// here; anything else is left to the database.
fn could_fit(filter: &Filter, document: &Document) -> bool {
    let id;
    let found = match filter.field {
        Field::Id => {
            id = Value::String(document.id.clone());
            &id
        }
        Field::Body(_) => match filter.field.in_body(&document.body) {
            Some(value) => value,
            None => return true,
        },
        _ => return true,
    };
    match (&*filter.operator, &filter.value) {
        ("eq", wanted) => could_equal(found, wanted),
        ("in", Value::Array(list)) => list.iter().any(|wanted| could_equal(found, wanted)),
        _ => true,
    }
}

fn could_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(_), Value::Array(_)) | (Value::Object(_), Value::Object(_)) => true,
        _ => a == b,
    }
}

async fn ask(caller: &Caller, question: &Question) -> ApiResult<Arc<Answer>> {
    let (rows, narrow) = match question {
        Question::Collection { find, .. } => {
            let (rows, _, owner) = documents::find_with_rule(caller, find).await?;
            let narrow = Narrow {
                owner,
                ..Narrow::default()
            };
            (rows, narrow)
        }
        Question::Table { name, query } => {
            let params = params(Some(query.clone()))?;
            let mut connection = caller.connect().await?;
            let mut transaction = caller.begin(&mut connection, true).await?;
            let table = Table::load_open(&mut transaction, name, caller).await?;
            let statement = table.select_each(&params)?;
            let rows = bind_scalar(&statement.sql, &statement.values)
                .fetch_all(&mut *transaction)
                .await?;
            let narrow = Narrow {
                columns: table.exact_filters(&params),
                ..Narrow::default()
            };
            (rows, narrow)
        }
    };
    Ok(Arc::new(Answer { rows, narrow }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn document(body: Value) -> Document {
        Document {
            collection: "notes".into(),
            id: "one".into(),
            body,
        }
    }

    #[test]
    fn only_changes_that_could_matter() {
        let filter = |field: &str, operator: &str, value: Value| Filter {
            field: Field::parse(field).unwrap(),
            operator: operator.into(),
            value,
        };
        let one = document(json!({ "room": "a", "n": 1, "in": { "x": true } }));
        for (field, operator, value, expected) in [
            ("room", "eq", json!("a"), true),
            ("room", "eq", json!("b"), false),
            ("n", "eq", json!(1.0), true),
            ("in.x", "eq", json!(false), false),
            ("missing", "eq", json!(null), true),
            ("missing", "eq", json!("a"), false),
            ("room", "in", json!(["b", "a"]), true),
            ("room", "in", json!(["b"]), false),
            ("n", "gt", json!(5), true),
            ("_id", "eq", json!("two"), false),
            ("_createdAt", "eq", json!("2026-01-01"), true),
        ] {
            assert_eq!(
                could_fit(&filter(field, operator, value.clone()), &one),
                expected,
                "{field} {operator} {value}"
            );
        }
    }
}
