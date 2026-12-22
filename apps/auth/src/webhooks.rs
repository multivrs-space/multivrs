//! Tells an app's servers what happened to its users and sessions.
//!
//! Database triggers write each event beside the change itself; this sends
//! them, signed the Standard Webhooks way (standardwebhooks.com), and tries
//! again for about a day when an endpoint doesn't answer with a 2xx.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use rand::RngCore;
use rand::rngs::OsRng;
use serde_json::{Value, json};
use sha2::Sha256;
use tokio::sync::Semaphore;

use crate::{State, crypto};

pub const EVENTS: [&str; 12] = [
    "user.created",
    "user.updated",
    "user.deleted",
    // A guest signed in to an account that was there already.
    "user.guest_joined",
    "session.created",
    "session.ended",
    "organization.created",
    "organization.updated",
    "organization.deleted",
    "organization.member_added",
    "organization.member_updated",
    "organization.member_removed",
];

/// How long to wait after each failed try. After the last one we give up.
const WAITS: [i64; 7] = [5, 300, 1800, 7200, 18_000, 36_000, 36_000];
/// Longer than a try can take, so nobody else picks up one under way.
const LEASE_SECONDS: i32 = 60;
const AT_ONCE: usize = 64;
/// Finished deliveries are kept this long, to look at and send again.
pub const KEEP_DAYS: i32 = 30;

pub fn new_secret() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    format!("whsec_{}", STANDARD.encode(bytes))
}

pub fn sign(secret: &str, id: &str, timestamp: i64, body: &str) -> anyhow::Result<String> {
    let key = STANDARD.decode(secret.trim_start_matches("whsec_"))?;
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&key)?;
    mac.update(format!("{id}.{timestamp}.{body}").as_bytes());
    Ok(format!(
        "v1,{}",
        STANDARD.encode(mac.finalize().into_bytes())
    ))
}

#[derive(sqlx::FromRow)]
struct Due {
    id: String,
    event: String,
    data: Value,
    created_at: DateTime<Utc>,
    /// Counting this one.
    attempts: i32,
    endpoint_id: String,
    url: String,
    secret_enc: Vec<u8>,
}

/// Take what's due, a few per endpoint so a slow one can't hold up the rest.
async fn claim(state: &State, most: i64) -> sqlx::Result<Vec<Due>> {
    sqlx::query_as(
        "WITH due AS ( \
           SELECT d.id FROM webhook_endpoints e CROSS JOIN LATERAL ( \
             SELECT id FROM webhook_deliveries \
             WHERE endpoint_id = e.id AND next_attempt_at <= now() \
             ORDER BY next_attempt_at LIMIT 8 FOR UPDATE SKIP LOCKED \
           ) d WHERE e.enabled LIMIT $1 \
         ) \
         UPDATE webhook_deliveries d SET attempts = d.attempts + 1, last_attempt_at = now(), \
           next_attempt_at = now() + make_interval(secs => $2) \
         FROM due, webhook_endpoints e WHERE d.id = due.id AND e.id = d.endpoint_id \
         RETURNING d.id, d.event, d.data, d.created_at, d.attempts, e.id AS endpoint_id, e.url, e.secret_enc",
    )
    .bind(most)
    .bind(f64::from(LEASE_SECONDS))
    .fetch_all(&state.db)
    .await
}

/// Send for as long as the service runs.
pub async fn run(state: State) {
    let slots = Arc::new(Semaphore::new(AT_ONCE));
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let free = slots.available_permits();
        if free == 0 {
            continue;
        }
        let due = match claim(&state, free as i64).await {
            Ok(due) => due,
            Err(error) => {
                tracing::warn!(?error, "claim webhooks");
                continue;
            }
        };
        for delivery in due {
            let Ok(slot) = slots.clone().acquire_owned().await else {
                return;
            };
            let state = state.clone();
            tokio::spawn(async move {
                let _slot = slot;
                if let Err(error) = deliver(&state, delivery).await {
                    tracing::warn!(?error, "record webhook");
                }
            });
        }
    }
}

async fn post(state: &State, due: &Due) -> Result<u16, String> {
    let body =
        json!({ "type": due.event, "timestamp": due.created_at, "data": due.data }).to_string();
    let now = Utc::now().timestamp();
    let signature = crypto::decrypt(&state.config.encryption_key, &due.secret_enc)
        .and_then(|secret| sign(&String::from_utf8(secret)?, &due.id, now, &body))
        .map_err(|_| "We couldn't sign it.".to_string())?;
    state
        .outside
        .post(&due.url)
        .header("content-type", "application/json")
        .header("webhook-id", &due.id)
        .header("webhook-timestamp", now.to_string())
        .header("webhook-signature", signature)
        .body(body)
        .send()
        .await
        .map(|response| response.status().as_u16())
        .map_err(|error| {
            if error.is_timeout() {
                "It took more than 10 seconds to answer.".into()
            } else {
                "We couldn't connect to it.".into()
            }
        })
}

async fn deliver(state: &State, due: Due) -> sqlx::Result<()> {
    let answer = post(state, &due).await;
    let status = answer.as_ref().ok().copied();
    let arrived = status.is_some_and(|status| (200..300).contains(&status));
    // 410 Gone is an endpoint asking us to stop.
    if status == Some(410) {
        sqlx::query("UPDATE webhook_endpoints SET enabled = false WHERE id = $1")
            .bind(&due.endpoint_id)
            .execute(&state.db)
            .await?;
    }
    let wait = usize::try_from(due.attempts - 1)
        .ok()
        .and_then(|tried| WAITS.get(tried))
        .filter(|_| !arrived && status != Some(410));
    sqlx::query(
        "UPDATE webhook_deliveries SET last_status = $2, last_error = $3, \
         delivered_at = CASE WHEN $4 THEN now() END, \
         next_attempt_at = now() + make_interval(secs => $5) WHERE id = $1",
    )
    .bind(&due.id)
    .bind(status.map(i32::from))
    .bind(answer.err())
    .bind(arrived)
    .bind(wait.map(|seconds| *seconds as f64))
    .execute(&state.db)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The example from the Standard Webhooks specification.
    #[test]
    fn signs_as_the_standard_says() {
        let signature = sign(
            "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
            "msg_p5jXN8AQM9LWM0D4loKWxJek",
            1614265330,
            r#"{"test": 2432232314}"#,
        )
        .unwrap();
        assert_eq!(signature, "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    }
}
