//! Copies an app's activity log to a service of its own, in order, a batch at
//! a time. Nothing is skipped: after a failure the same batch goes again.

use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;

use crate::{State, crypto, webhooks};

const BATCH: i64 = 500;
const AT_ONCE: i64 = 16;
/// Longer than one can take, so nobody else sends the same batch.
const LEASE_SECONDS: i32 = 60;

#[derive(Clone, sqlx::FromRow, Serialize)]
pub struct Entry {
    pub id: i64,
    pub action: String,
    pub user_id: Option<String>,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
    pub data: Value,
    pub at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
pub struct Stream {
    pub app_id: String,
    pub url: String,
    pub authorization_enc: Option<Vec<u8>>,
    pub secret_enc: Vec<u8>,
    pub sent_to: i64,
}

/// Send some entries; the error is a few words on what went wrong.
pub async fn post(state: &State, to: &Stream, entries: &[Entry]) -> Result<(), String> {
    let body = serde_json::to_string(entries).map_err(|_| "We couldn't write it.".to_string())?;
    let ends = (entries.first(), entries.last());
    let id = match ends {
        (Some(first), Some(last)) => format!("log_{}_{}", first.id, last.id),
        _ => crypto::new_id("log"),
    };
    let key = &state.config.encryption_key;
    let open = |sealed: &[u8]| {
        crypto::decrypt(key, sealed).and_then(|plain| Ok(String::from_utf8(plain)?))
    };
    let now = Utc::now().timestamp();
    let signature = open(&to.secret_enc)
        .and_then(|secret| webhooks::sign(&secret, &id, now, &body))
        .map_err(|_| "We couldn't sign it.".to_string())?;
    let mut request = state
        .outside
        .post(&to.url)
        .header("content-type", "application/json")
        .header("webhook-id", id)
        .header("webhook-timestamp", now.to_string())
        .header("webhook-signature", signature);
    if let Some(sealed) = &to.authorization_enc {
        let value = open(sealed).map_err(|_| "We couldn't read its key.".to_string())?;
        request = request.header("authorization", value);
    }
    match request.body(body).send().await {
        Ok(answer) if answer.status().is_success() => Ok(()),
        Ok(answer) => Err(format!("It answered with {}.", answer.status().as_u16())),
        Err(error) if error.is_timeout() => Err("It took more than 10 seconds to answer.".into()),
        Err(_) => Err("We couldn't connect to it.".into()),
    }
}

/// Send one stream's next batch. True when there may be more waiting.
async fn advance(state: &State, stream: &Stream) -> sqlx::Result<bool> {
    // The newest few seconds wait, in case an older entry is still being saved.
    let entries: Vec<Entry> = sqlx::query_as(
        "SELECT id, action, user_id, ip, user_agent, data, at FROM audit_log \
         WHERE app_id = $1 AND id > $2 AND at < now() - interval '5 seconds' ORDER BY id LIMIT $3",
    )
    .bind(&stream.app_id)
    .bind(stream.sent_to)
    .bind(BATCH)
    .fetch_all(&state.db)
    .await?;
    let full = entries.len() as i64 == BATCH;
    let Some(last) = entries.last() else {
        sqlx::query("UPDATE log_streams SET next_attempt_at = now() + interval '10 seconds' WHERE app_id = $1")
            .bind(&stream.app_id)
            .execute(&state.db)
            .await?;
        return Ok(false);
    };
    match post(state, stream, &entries).await {
        Ok(()) => {
            // Unless it was pointed somewhere else meanwhile.
            sqlx::query(
                "UPDATE log_streams SET sent_to = $3, failures = 0, last_error = NULL, last_sent_at = now(), \
                 next_attempt_at = now() WHERE app_id = $1 AND sent_to = $2",
            )
            .bind(&stream.app_id)
            .bind(stream.sent_to)
            .bind(last.id)
            .execute(&state.db)
            .await?;
            Ok(full)
        }
        Err(problem) => {
            // 10 seconds, 20, 40… up to an hour.
            sqlx::query(
                "UPDATE log_streams SET failures = failures + 1, last_error = $2, \
                 next_attempt_at = now() + least(interval '1 hour', interval '10 seconds' * power(2, least(failures, 10))) \
                 WHERE app_id = $1",
            )
            .bind(&stream.app_id)
            .bind(problem)
            .execute(&state.db)
            .await?;
            Ok(false)
        }
    }
}

async fn claim(state: &State) -> sqlx::Result<Vec<Stream>> {
    sqlx::query_as(
        "WITH due AS (SELECT app_id FROM log_streams WHERE enabled AND next_attempt_at <= now() \
            ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED) \
         UPDATE log_streams s SET next_attempt_at = now() + make_interval(secs => $2) \
         FROM due WHERE s.app_id = due.app_id \
         RETURNING s.app_id, s.url, s.authorization_enc, s.secret_enc, s.sent_to",
    )
    .bind(AT_ONCE)
    .bind(f64::from(LEASE_SECONDS))
    .fetch_all(&state.db)
    .await
}

/// Send for as long as the service runs.
pub async fn run(state: State) {
    let mut tick = tokio::time::interval(Duration::from_secs(2));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let due = match claim(&state).await {
            Ok(due) => due,
            Err(error) => {
                tracing::warn!(?error, "claim log streams");
                continue;
            }
        };
        let mut sending = tokio::task::JoinSet::new();
        for stream in due {
            let state = state.clone();
            sending.spawn(async move {
                if let Err(error) = advance(&state, &stream).await {
                    tracing::warn!(?error, "send a log stream");
                }
            });
        }
        while sending.join_next().await.is_some() {}
    }
}
