//! Six-digit email codes for sign-in, verification and password reset.
//! Codes are keyed hashes, single use, valid ten minutes, five tries.

use serde_json::Value;
use sqlx::PgPool;

use crate::crypto;

pub const MAX_TRIES: i32 = 5;
const LIFETIME_MINUTES: i32 = 10;
const RESEND_COOLDOWN_SECONDS: i32 = 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    SignIn,
    VerifyEmail,
    ResetPassword,
}

impl Purpose {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SignIn => "sign_in",
            Self::VerifyEmail => "verify_email",
            Self::ResetPassword => "reset_password",
        }
    }
}

pub enum Started {
    Code(String),
    /// A code went out moments ago; the earlier one is still good.
    Cooldown,
}

fn hash(secret: &[u8], app_id: &str, purpose: Purpose, target: &str, code: &str) -> Vec<u8> {
    crypto::keyed_hash(
        secret,
        &[app_id, purpose.as_str(), &target.to_ascii_lowercase(), code],
    )
}

pub async fn start(
    db: &PgPool,
    secret: &[u8],
    app_id: &str,
    purpose: Purpose,
    target: &str,
    data: Value,
) -> sqlx::Result<Started> {
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!(
            "{app_id}:{}:{}",
            purpose.as_str(),
            target.to_ascii_lowercase()
        ))
        .execute(&mut *tx)
        .await?;
    let recent: Option<(i64,)> = sqlx::query_as(&format!(
        "SELECT 1::bigint FROM verifications WHERE app_id = $1 AND purpose = $2 AND lower(target) = lower($3) \
         AND consumed_at IS NULL AND created_at > now() - interval '{RESEND_COOLDOWN_SECONDS} seconds' LIMIT 1"
    ))
    .bind(app_id)
    .bind(purpose.as_str())
    .bind(target)
    .fetch_optional(&mut *tx)
    .await?;
    if recent.is_some() {
        return Ok(Started::Cooldown);
    }
    // A new code replaces any earlier one for the same purpose.
    sqlx::query(
        "UPDATE verifications SET consumed_at = now() WHERE app_id = $1 AND purpose = $2 \
         AND lower(target) = lower($3) AND consumed_at IS NULL",
    )
    .bind(app_id)
    .bind(purpose.as_str())
    .bind(target)
    .execute(&mut *tx)
    .await?;
    let code = crypto::six_digit_code();
    sqlx::query(&format!(
        "INSERT INTO verifications (id, app_id, purpose, target, code_hash, data, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6, now() + interval '{LIFETIME_MINUTES} minutes')"
    ))
    .bind(crypto::new_id("ver"))
    .bind(app_id)
    .bind(purpose.as_str())
    .bind(target)
    .bind(hash(secret, app_id, purpose, target, &code))
    .bind(data)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Started::Code(code))
}

pub enum Checked {
    Ok(Value),
    Wrong,
    /// Expired, used up, or never sent.
    Gone,
}

/// Check a code and consume it when it matches.
pub async fn check(
    db: &PgPool,
    secret: &[u8],
    app_id: &str,
    purpose: Purpose,
    target: &str,
    code: &str,
) -> sqlx::Result<Checked> {
    let code: String = code.chars().filter(char::is_ascii_digit).collect();
    let mut tx = db.begin().await?;
    let row: Option<(String, Vec<u8>, i32, Value)> = sqlx::query_as(
        "SELECT id, code_hash, tries, data FROM verifications WHERE app_id = $1 AND purpose = $2 \
         AND lower(target) = lower($3) AND consumed_at IS NULL AND expires_at > now() \
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
    )
    .bind(app_id)
    .bind(purpose.as_str())
    .bind(target)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, stored, tries, data)) = row else {
        return Ok(Checked::Gone);
    };
    if tries >= MAX_TRIES {
        return Ok(Checked::Gone);
    }
    if code.len() == 6 && crypto::equal(&stored, &hash(secret, app_id, purpose, target, &code)) {
        sqlx::query("UPDATE verifications SET consumed_at = now() WHERE id = $1")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(Checked::Ok(data));
    }
    sqlx::query("UPDATE verifications SET tries = tries + 1 WHERE id = $1")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(if tries + 1 >= MAX_TRIES {
        Checked::Gone
    } else {
        Checked::Wrong
    })
}
