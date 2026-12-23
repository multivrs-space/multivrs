//! Emailed proof of an address: a six-digit code, a link, or both. Codes are
//! keyed hashes, single use, valid ten minutes, five tries. A link holds a
//! long random token, and using either one uses up the other.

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
    ChangeEmail,
    /// For an account from a provider that vouched for no address.
    ProviderEmail,
}

impl Purpose {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SignIn => "sign_in",
            Self::VerifyEmail => "verify_email",
            Self::ResetPassword => "reset_password",
            Self::ChangeEmail => "change_email",
            Self::ProviderEmail => "provider_email",
        }
    }
}

/// What to send, and to whom.
pub struct Ask<'a> {
    pub app_id: &'a str,
    pub purpose: Purpose,
    pub target: &'a str,
    /// Make a link too, remembering the browser that asked by its token.
    pub link_for: Option<&'a str>,
    /// Kept for whoever opens the link.
    pub data: Value,
    /// A code known beforehand, for test users.
    pub fixed: Option<&'static str>,
}

/// What every test user's code is.
pub const TEST_CODE: &str = "424242";

pub enum Started {
    Sent {
        code: String,
        link: Option<String>,
    },
    /// One went out moments ago, and is still good.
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
    Ask {
        app_id,
        purpose,
        target,
        link_for,
        data,
        fixed,
    }: Ask<'_>,
) -> sqlx::Result<Started> {
    let browser = link_for.map(|token| crypto::sha256(token.as_bytes()));
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!(
            "{app_id}:{}:{}",
            purpose.as_str(),
            target.to_ascii_lowercase()
        ))
        .execute(&mut *tx)
        .await?;
    let recent: Option<(String, Option<Vec<u8>>)> = sqlx::query_as(&format!(
        "SELECT id, browser_hash FROM verifications WHERE app_id = $1 AND purpose = $2 AND lower(target) = lower($3) \
         AND consumed_at IS NULL AND created_at > now() - interval '{RESEND_COOLDOWN_SECONDS} seconds' ORDER BY created_at DESC LIMIT 1"
    ))
    .bind(app_id)
    .bind(purpose.as_str())
    .bind(target)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((id, asked_by)) = recent {
        // The same browser may have set out for somewhere else since.
        if browser.is_some() && asked_by == browser {
            sqlx::query("UPDATE verifications SET data = $2 WHERE id = $1")
                .bind(&id)
                .bind(&data)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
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
    let code = fixed.map_or_else(crypto::six_digit_code, str::to_string);
    let link = link_for.map(|_| crypto::random_token(32));
    sqlx::query(&format!(
        "INSERT INTO verifications (id, app_id, purpose, target, code_hash, data, link_hash, browser_hash, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + interval '{LIFETIME_MINUTES} minutes')"
    ))
    .bind(crypto::new_id("ver"))
    .bind(app_id)
    .bind(purpose.as_str())
    .bind(target)
    .bind(hash(secret, app_id, purpose, target, &code))
    .bind(data)
    .bind(link.as_ref().map(|token| crypto::sha256(token.as_bytes())))
    .bind(browser)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Started::Sent { code, link })
}

/// A link someone opened, not used yet.
pub struct Link {
    pub verifies_email: bool,
    pub email: String,
    pub data: Value,
    /// Opened in the browser that asked for it.
    pub same_browser: bool,
}

const LINK_LIVE: &str = "app_id = $1 AND link_hash = $2 AND consumed_at IS NULL \
     AND expires_at > now() AND purpose IN ('sign_in', 'verify_email')";

/// Look at a link without using it up, since mail scanners open links too.
pub async fn peek_link(
    db: &PgPool,
    app_id: &str,
    token: &str,
    browser: Option<&str>,
) -> sqlx::Result<Option<Link>> {
    let row: Option<(String, String, Value, Option<Vec<u8>>)> = sqlx::query_as(&format!(
        "SELECT purpose, target, data, browser_hash FROM verifications WHERE {LINK_LIVE}"
    ))
    .bind(app_id)
    .bind(crypto::sha256(token.as_bytes()))
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(purpose, email, data, asked_by)| Link {
        verifies_email: purpose == Purpose::VerifyEmail.as_str(),
        email,
        data,
        same_browser: browser
            .zip(asked_by)
            .is_some_and(|(token, hash)| crypto::equal(&crypto::sha256(token.as_bytes()), &hash)),
    }))
}

/// Use a link up. False when someone already has.
pub async fn use_link(db: &PgPool, app_id: &str, token: &str) -> sqlx::Result<bool> {
    Ok(sqlx::query(&format!(
        "UPDATE verifications SET consumed_at = now() WHERE {LINK_LIVE}"
    ))
    .bind(app_id)
    .bind(crypto::sha256(token.as_bytes()))
    .execute(db)
    .await?
    .rows_affected()
        == 1)
}

/// Whether a code for this was asked for lately and not used yet, so a new one
/// may replace it.
pub async fn pending(
    db: &PgPool,
    app_id: &str,
    purpose: Purpose,
    target: &str,
) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM verifications WHERE app_id = $1 AND purpose = $2 \
         AND lower(target) = lower($3) AND consumed_at IS NULL AND created_at > now() - interval '30 minutes')",
    )
    .bind(app_id)
    .bind(purpose.as_str())
    .bind(target)
    .fetch_one(db)
    .await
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
