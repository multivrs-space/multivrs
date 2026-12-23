//! What runs later, by the clock or after a change. A mutation runs in the
//! same transaction that marks its job as done, so it happens exactly once.
//! An action can't be undone, so it's only started again if it says so.

use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::postgres::PgListener;
use sqlx::{Connection, PgConnection, Row};
use tokio::time::Instant;

use super::call::Failure;
use super::{Asked, Engine, Kind, Source};
use crate::error::{ApiError, ApiResult};

/// Another copy of the service may have put something there.
const LOOK_EVERY: Duration = Duration::from_secs(60);
const MOST_WAIT: Duration = Duration::from_secs(10 * 60);
const CLEAN_EVERY: Duration = Duration::from_secs(60 * 60);
const TRIES: i32 = 5;
const MUTATIONS: usize = 2;
const ACTIONS: usize = 16;

/// When a cron comes round after this.
pub fn next_time(every: &Value, after: DateTime<Utc>) -> Result<DateTime<Utc>, String> {
    if let Some(cron) = every["cron"].as_str() {
        if cron.split_whitespace().count() != 5 {
            return Err(format!(
                "{cron} has to be five fields, such as 0 9 * * 1 for Mondays at 9:00 UTC"
            ));
        }
        return croner::Cron::from_str(cron)
            .and_then(|cron| cron.find_next_occurrence(&after, false))
            .map_err(|error| format!("{cron} doesn't work: {error}"));
    }
    let seconds = every["seconds"].as_f64().unwrap_or(0.0);
    if !(1.0..=366.0 * 86_400.0).contains(&seconds) {
        return Err("Run it every second at most, and every year at least".into());
    }
    Ok(after + chrono::Duration::milliseconds((seconds * 1000.0) as i64))
}

struct Job {
    id: String,
    function: String,
    args: Value,
    tries: i32,
}

impl Job {
    fn asked(&self) -> Asked {
        Asked {
            name: self.function.clone(),
            args: self.args.clone(),
            auth: Value::Null,
            stranger: false,
            source: Source::Job,
            request: None,
            depth: 0,
        }
    }
}

/// Look after a database's jobs for as long as it has any to come.
pub async fn keep(engine: Arc<Engine>) {
    let mut trouble = Duration::from_secs(5);
    let mut cleaned: Option<Instant> = None;
    let mut ear: Option<PgListener> = None;
    while !engine.is_retired() {
        let wait = match engine.turn().await {
            Ok(Some(wait)) => {
                trouble = Duration::from_secs(5);
                wait
            }
            // Nothing to come: leave the database in peace, so an unused one
            // can be paused. Scheduling something starts this again.
            Ok(None) => {
                if engine.rest() {
                    return;
                }
                continue;
            }
            Err(error) => {
                tracing::warn!(database = %engine.database.login.id, ?error, "jobs have to wait");
                trouble = (trouble * 2).min(MOST_WAIT);
                trouble
            }
        };
        if cleaned.is_none_or(|at| at.elapsed() > CLEAN_EVERY) {
            cleaned = Some(Instant::now());
            if let Err(error) = engine.clean().await {
                tracing::warn!(?error, "old jobs and logs stayed");
            }
        }
        // Whoever changes a row may be anybody, so Postgres has to tell us.
        if !engine.follows_changes().await {
            ear = None;
        } else if ear.is_none() {
            ear = engine.listen().await;
            if ear.is_some() {
                // What came before we listened.
                continue;
            }
        }
        tokio::select! {
            () = engine.wake.notified() => {}
            () = tokio::time::sleep(wait) => {}
            // It connects again by itself; until then we look now and then.
            _ = async {
                match &mut ear {
                    Some(ear) => {
                        if ear.recv().await.is_err() {
                            tokio::time::sleep(LOOK_EVERY / 12).await;
                        }
                    }
                    None => std::future::pending().await,
                }
            } => {}
        }
    }
}

impl Engine {
    async fn follows_changes(&self) -> bool {
        self.deployed
            .lock()
            .await
            .as_ref()
            .is_some_and(|one| one.follows_changes)
    }

    async fn listen(&self) -> Option<PgListener> {
        let ear = async {
            let mut ear = PgListener::connect_with(&self.database.pool).await?;
            ear.listen("multivrs_jobs").await?;
            Ok::<_, sqlx::Error>(ear)
        };
        ear.await
            .inspect_err(|error| tracing::warn!(?error, "changes are heard late"))
            .ok()
    }

    /// Start what's due, and say how long until there's more.
    async fn turn(self: &Arc<Self>) -> ApiResult<Option<Duration>> {
        let mut connection = self.owner.connect().await?;
        let deployed = match self.current(&mut connection).await {
            Ok(deployed) => deployed,
            Err(ApiError::NotFound(_)) => return Ok(None),
            Err(error) => return Err(error),
        };
        fire(&mut connection).await?;
        // Its service stopped before it was over. Whether it did what it was
        // for, nobody knows, so it's only started again if it says so.
        let interrupted: Vec<(String, String, i32)> = sqlx::query_as(
            "SELECT id, function, tries FROM _mv.jobs \
             WHERE state = 'running' AND started_at < now() - interval '15 minutes'",
        )
        .persistent(false)
        .fetch_all(&mut *connection)
        .await?;
        for (id, function, tries) in interrupted {
            let retries = deployed.function(&function).map_or(0, |one| one.retries);
            let why = "It was interrupted.";
            after_failure(&mut connection, &id, why, tries, retries).await?;
        }
        let due: Vec<(String, String)> = sqlx::query_as(
            "SELECT id, function FROM _mv.jobs WHERE state = 'waiting' AND run_at <= now() \
             ORDER BY run_at LIMIT 200",
        )
        .persistent(false)
        .fetch_all(&mut *connection)
        .await?;
        drop(connection);
        let many = due.len() == 200;
        let mut full = false;
        let mut mutations = Vec::new();
        for (id, function) in due {
            match deployed.function(&function).map(|one| one.kind) {
                Ok(Kind::Action) => {
                    // The others wait for one of these to be over.
                    let Ok(place) = self.acting.clone().try_acquire_owned() else {
                        full = true;
                        continue;
                    };
                    let retries = deployed.function(&function).map_or(0, |one| one.retries);
                    if let Some(job) = self.claim(&id).await? {
                        let engine = self.clone();
                        tokio::spawn(async move {
                            engine.act_job(job, retries).await;
                            drop(place);
                            engine.wake.notify_one();
                        });
                    }
                }
                Ok(_) => mutations.push(id),
                Err(_) => {
                    let gone = format!("There's no function called {function} any more.");
                    self.finish(&id, Some(&gone)).await?;
                }
            }
        }
        // A few side by side, so one that's slow doesn't hold up the rest.
        let left = Arc::new(tokio::sync::Mutex::new(mutations.into_iter()));
        let mut working = tokio::task::JoinSet::<ApiResult<()>>::new();
        for _ in 0..MUTATIONS {
            let (engine, left) = (self.clone(), left.clone());
            working.spawn(async move {
                loop {
                    let Some(id) = left.lock().await.next() else {
                        return Ok(());
                    };
                    engine.change_job(&id).await?;
                }
            });
        }
        while let Some(done) = working.join_next().await {
            done.map_err(anyhow::Error::from)??;
        }
        if many && !full {
            return Ok(Some(Duration::ZERO));
        }
        let ms: Option<f64> = sqlx::query_scalar(
            "SELECT (extract(epoch FROM least( \
               (SELECT min(run_at) FROM _mv.jobs WHERE state = 'waiting'), \
               (SELECT min(next_at) FROM _mv.crons), \
               (SELECT now() + interval '1 minute' FROM _mv.jobs WHERE state = 'running' LIMIT 1) \
             ) - now()) * 1000)::float8",
        )
        .persistent(false)
        .fetch_one(&self.database.pool)
        .await?;
        // Something else may bring work, so we stay.
        let ms = ms.or(deployed.follows_changes.then_some(f64::MAX));
        Ok(ms.map(|ms| {
            let least = if full { 1000.0 } else { 0.0 };
            Duration::from_millis(ms.max(least).min(1e9).ceil() as u64).min(LOOK_EVERY)
        }))
    }

    /// Take an action's job, so nobody else starts it.
    async fn claim(&self, id: &str) -> ApiResult<Option<Job>> {
        let row = sqlx::query(
            "UPDATE _mv.jobs SET state = 'running', started_at = clock_timestamp(), tries = tries + 1 \
             WHERE id = $1 AND state = 'waiting' RETURNING id, function, args, tries",
        )
        .bind(id)
        .persistent(false)
        .fetch_optional(&self.database.pool)
        .await?;
        row.map(|row| {
            Ok(Job {
                id: row.try_get("id")?,
                function: row.try_get("function")?,
                args: row.try_get("args")?,
                tries: row.try_get("tries")?,
            })
        })
        .transpose()
    }

    async fn act_job(self: &Arc<Self>, job: Job, retries: i32) {
        let error = match self.call(job.asked()).await.map(|done| done.value) {
            Ok(Ok(_)) => None,
            Ok(Err(error)) | Err(error) => Some(error.in_full()),
        };
        for _ in 0..5 {
            let kept = async {
                let mut connection = self.owner.connect().await?;
                match &error {
                    None => finish(&mut connection, &job.id, None).await,
                    Some(why) => {
                        after_failure(&mut connection, &job.id, why, job.tries, retries).await
                    }
                }
            };
            match kept.await {
                Ok(()) => return,
                Err(why) => tracing::warn!(?why, "a job's end wasn't kept"),
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }

    async fn finish(&self, id: &str, error: Option<&str>) -> ApiResult<()> {
        finish(&mut *self.owner.connect().await?, id, error).await
    }

    /// A mutation's job, done and marked as done in one transaction.
    async fn change_job(self: &Arc<Self>, id: &str) -> ApiResult<()> {
        let _slot = self.slots.acquire().await.map_err(anyhow::Error::from)?;
        let mut connection = self.owner.connect().await?;
        for attempt in 1_u32.. {
            let turn = self.turn_of(attempt).await;
            let mut transaction = connection.begin().await?;
            sqlx::query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
                .execute(&mut *transaction)
                .await?;
            // Somebody else has it if we don't get it.
            let row = sqlx::query(
                "SELECT function, args FROM _mv.jobs WHERE id = $1 AND state = 'waiting' \
                 FOR UPDATE SKIP LOCKED",
            )
            .bind(id)
            .persistent(false)
            .fetch_optional(&mut *transaction)
            .await;
            let row = match row.map_err(ApiError::from) {
                Err(ApiError::Again) => return Ok(()),
                row => row?,
            };
            let Some(row) = row else { return Ok(()) };
            let job = Job {
                id: id.to_string(),
                function: row.try_get("function")?,
                args: row.try_get("args")?,
                tries: 0,
            };
            let (done, entry) = self.run_job(&job.asked(), &mut transaction).await;
            let done = match done {
                Ok(_) => match finish(&mut transaction, id, None).await {
                    Ok(()) => transaction.commit().await.map_err(ApiError::from),
                    Err(error) => {
                        let _ = transaction.rollback().await;
                        Err(error)
                    }
                }
                .map_err(Failure::from),
                Err(failure) => {
                    let _ = transaction.rollback().await;
                    Err(failure)
                }
            };
            match done {
                Ok(()) => self.log(entry),
                Err(Failure::Refused(ApiError::Again)) if attempt < 10 => {
                    drop(turn);
                    tokio::time::sleep(Duration::from_millis(1 << attempt)).await;
                    continue;
                }
                // Not the function's doing, so it gets another chance.
                Err(Failure::Refused(ApiError::Unavailable(_) | ApiError::Again)) => {
                    let why = entry.error.clone().unwrap_or_default();
                    self.log(entry);
                    sqlx::query(
                        "UPDATE _mv.jobs SET tries = tries + 1, error = $2, \
                           run_at = now() + interval '5 seconds' * 2 ^ tries, \
                           state = CASE WHEN tries + 1 >= $3 THEN 'failed' ELSE state END, \
                           finished_at = CASE WHEN tries + 1 >= $3 THEN now() END \
                         WHERE id = $1 AND state = 'waiting'",
                    )
                    .bind(id)
                    .bind(why)
                    .bind(TRIES)
                    .persistent(false)
                    .execute(&mut *connection)
                    .await?;
                }
                Err(_) => {
                    let why = entry.error.clone().unwrap_or_default();
                    self.log(entry);
                    finish(&mut connection, id, Some(&why)).await?;
                }
            }
            return Ok(());
        }
        Ok(())
    }

    async fn clean(&self) -> ApiResult<()> {
        for sql in [
            "DELETE FROM _mv.function_logs WHERE at < now() - interval '7 days'",
            "DELETE FROM _mv.jobs WHERE finished_at < now() - interval '7 days'",
            // However busy it is, logs don't fill the database.
            "DELETE FROM _mv.function_logs WHERE id <= (SELECT max(id) - 100000 FROM _mv.function_logs)",
        ] {
            sqlx::query(sql)
                .persistent(false)
                .execute(&self.database.pool)
                .await?;
        }
        Ok(())
    }
}

/// An action went wrong: again a little later, if it may, or never.
async fn after_failure(
    connection: &mut PgConnection,
    id: &str,
    why: &str,
    tries: i32,
    retries: i32,
) -> ApiResult<()> {
    if tries > retries {
        return finish(connection, id, Some(why)).await;
    }
    sqlx::query(
        "UPDATE _mv.jobs SET state = 'waiting', error = $2, \
           run_at = now() + interval '1 second' * least(2 ^ $3, 3600) \
         WHERE id = $1 AND state = 'running'",
    )
    .bind(id)
    .bind(why.replace('\0', ""))
    .bind(tries - 1)
    .persistent(false)
    .execute(connection)
    .await?;
    Ok(())
}

pub const ACTIONS_AT_ONCE: usize = ACTIONS;

async fn finish(connection: &mut PgConnection, id: &str, error: Option<&str>) -> ApiResult<()> {
    sqlx::query(
        "UPDATE _mv.jobs SET state = CASE WHEN $2::text IS NULL THEN 'done' ELSE 'failed' END, \
           error = $2, finished_at = clock_timestamp(), \
           started_at = coalesce(started_at, clock_timestamp()) \
         WHERE id = $1",
    )
    .bind(id)
    .bind(error.map(|text| text.replace('\0', "")))
    .persistent(false)
    .execute(connection)
    .await?;
    Ok(())
}

/// Make a job of every cron whose time has come. One that's still at the last
/// is left out this time.
async fn fire(connection: &mut PgConnection) -> ApiResult<()> {
    let mut transaction = connection.begin().await?;
    let due = sqlx::query(
        "SELECT name, every, function, args, to_json(next_at) #>> '{}' AS next FROM _mv.crons \
         WHERE next_at <= now() FOR UPDATE SKIP LOCKED",
    )
    .persistent(false)
    .fetch_all(&mut *transaction)
    .await?;
    for cron in due {
        let name: String = cron.try_get("name")?;
        let every: Value = cron.try_get("every")?;
        let now = Utc::now();
        // From when it was due, so an interval doesn't drift; from now if
        // that's already past again.
        let due: String = cron.try_get("next")?;
        let due = DateTime::parse_from_rfc3339(&due).map_or(now, |at| at.with_timezone(&Utc));
        let next = next_time(&every, due)
            .and_then(|next| {
                if next > now {
                    Ok(next)
                } else {
                    next_time(&every, now)
                }
            })
            .map_err(|error| anyhow::anyhow!(error))?;
        sqlx::query(
            "INSERT INTO _mv.jobs (function, args, run_at, cron) SELECT $2, $3, now(), $1 \
             WHERE NOT EXISTS (SELECT FROM _mv.jobs WHERE cron = $1 AND state IN ('waiting', 'running'))",
        )
        .bind(&name)
        .bind(cron.try_get::<String, _>("function")?)
        .bind(cron.try_get::<Value, _>("args")?)
        .persistent(false)
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "UPDATE _mv.crons SET next_at = $2::text::timestamptz, last_at = now() WHERE name = $1",
        )
        .bind(&name)
        .bind(next.to_rfc3339())
        .persistent(false)
        .execute(&mut *transaction)
        .await?;
    }
    transaction.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn crons_come_round() {
        let after: DateTime<Utc> = "2026-03-04T08:59:30Z".parse().unwrap();
        for (every, expected) in [
            (json!({ "seconds": 90 }), "2026-03-04T09:01:00Z"),
            (json!({ "cron": "0 9 * * 1" }), "2026-03-09T09:00:00Z"),
            (json!({ "cron": "*/15 * * * *" }), "2026-03-04T09:00:00Z"),
        ] {
            let expected: DateTime<Utc> = expected.parse().unwrap();
            assert_eq!(next_time(&every, after), Ok(expected), "{every}");
        }
        for every in [
            json!({ "seconds": 0 }),
            json!({ "cron": "nonsense" }),
            json!({ "cron": "* * * * * *" }),
            json!({ "cron": "99 * * * *" }),
        ] {
            assert!(next_time(&every, after).is_err(), "{every}");
        }
    }
}
