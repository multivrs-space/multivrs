//! Proof of work, to make bots pay. Before a request that sends an email or
//! makes an account, the browser finds a number by trying them one by one. It
//! takes a person's phone a moment they don't notice, and someone sending
//! thousands of requests a great deal of computing. Nobody clicks pictures,
//! and nothing about anyone is sent anywhere.

use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};
use subtle::ConstantTimeEq;

use crate::apps::App;
use crate::{State, crypto};

/// The browser tries half of these on average.
const NUMBERS: u32 = 60_000;
const LASTS_SECONDS: i64 = 600;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn signature(state: &State, app: &App, salt: &str, target: &str) -> String {
    hex(&crypto::keyed_hash(
        &state.config.code_secret,
        &["challenge", &app.id, salt, target],
    ))
}

/// A puzzle: which number, after this salt, has this SHA-256?
pub fn issue(state: &State, app: &App) -> Value {
    let expires = Utc::now().timestamp() + LASTS_SECONDS;
    let salt = format!("{}.{expires}.", crypto::random_token(12));
    let number = rand::Rng::gen_range(&mut rand::rngs::OsRng, 0..NUMBERS);
    let target = hex(&crypto::sha256(format!("{salt}{number}").as_bytes()));
    json!({
        "signature": signature(state, app, &salt, &target),
        "salt": salt,
        "target": target,
        "numbers": NUMBERS,
    })
}

#[derive(Deserialize)]
struct Proof {
    salt: String,
    number: u32,
    signature: String,
}

/// Why a request may not go on, for whoever made it to read. Always none
/// while the app has this turned off.
pub async fn refusal(
    state: &State,
    app: &App,
    proof: Option<&str>,
) -> sqlx::Result<Option<&'static str>> {
    if !app.settings.bot_protection {
        return Ok(None);
    }
    let again = Some("We couldn't check that you're human. Reload the page and try again.");
    let Some(proof) = proof.and_then(|text| serde_json::from_str::<Proof>(text).ok()) else {
        return Ok(again);
    };
    let Some(expires) = proof
        .salt
        .split('.')
        .nth(1)
        .and_then(|text| text.parse::<i64>().ok())
        .filter(|expires| *expires > Utc::now().timestamp())
    else {
        return Ok(again);
    };
    let target = hex(&crypto::sha256(
        format!("{}{}", proof.salt, proof.number).as_bytes(),
    ));
    let real = signature(state, app, &proof.salt, &target);
    if !bool::from(real.as_bytes().ct_eq(proof.signature.as_bytes())) {
        return Ok(again);
    }
    let spent = sqlx::query(
        "INSERT INTO spent_proofs (proof_hash, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING",
    )
    .bind(crypto::sha256(proof.salt.as_bytes()))
    .bind(expires as f64)
    .execute(&state.db)
    .await?;
    Ok((spent.rows_affected() == 0).then_some(again).flatten())
}
