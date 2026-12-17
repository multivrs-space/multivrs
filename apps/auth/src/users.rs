use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sqlx::{FromRow, PgPool, Postgres, Transaction};

use crate::crypto;

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct User {
    pub id: String,
    #[serde(skip)]
    pub app_id: String,
    pub email: Option<String>,
    pub email_verified: bool,
    pub name: Option<String>,
    pub image_url: Option<String>,
    pub public_metadata: Value,
    pub private_metadata: Value,
    pub unsafe_metadata: Value,
    pub banned: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub last_active_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct Identity {
    pub id: String,
    pub kind: String,
    #[serde(skip)]
    pub provider_subject: Option<String>,
    pub email: Option<String>,
    #[serde(skip)]
    pub secret: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

pub const USER_COLUMNS: &str = "id, app_id, email, email_verified, name, image_url, public_metadata, \
    private_metadata, unsafe_metadata, banned, created_at, updated_at, last_active_at";

pub fn normalize_email(email: &str) -> Option<String> {
    let email = email.trim().to_ascii_lowercase();
    let (local, domain) = email.split_once('@')?;
    let valid = !local.is_empty()
        && local.len() <= 64
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && email.len() <= 254
        && !email
            .chars()
            .any(|c| c.is_whitespace() || c == '<' || c == '>' || c == '"');
    valid.then_some(email)
}

pub async fn by_id(db: &PgPool, app_id: &str, id: &str) -> sqlx::Result<Option<User>> {
    sqlx::query_as(&format!(
        "SELECT {USER_COLUMNS} FROM users WHERE app_id = $1 AND id = $2"
    ))
    .bind(app_id)
    .bind(id)
    .fetch_optional(db)
    .await
}

pub async fn by_email(db: &PgPool, app_id: &str, email: &str) -> sqlx::Result<Option<User>> {
    sqlx::query_as(&format!(
        "SELECT {USER_COLUMNS} FROM users WHERE app_id = $1 AND lower(email) = lower($2)"
    ))
    .bind(app_id)
    .bind(email)
    .fetch_optional(db)
    .await
}

pub async fn create(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    email: &str,
    email_verified: bool,
    name: Option<&str>,
    image_url: Option<&str>,
) -> sqlx::Result<User> {
    sqlx::query_as(&format!(
        "INSERT INTO users (id, app_id, email, email_verified, name, image_url) VALUES ($1, $2, $3, $4, $5, $6) \
         RETURNING {USER_COLUMNS}"
    ))
    .bind(crypto::new_id("user"))
    .bind(app_id)
    .bind(email)
    .bind(email_verified)
    .bind(name)
    .bind(image_url)
    .fetch_one(&mut **tx)
    .await
}

pub async fn identities(db: &PgPool, app_id: &str, user_id: &str) -> sqlx::Result<Vec<Identity>> {
    sqlx::query_as(
        "SELECT id, kind, provider_subject, email, secret, created_at, last_used_at FROM identities \
         WHERE app_id = $1 AND user_id = $2 ORDER BY created_at",
    )
    .bind(app_id)
    .bind(user_id)
    .fetch_all(db)
    .await
}

pub async fn password_hash(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
) -> sqlx::Result<Option<String>> {
    let row: Option<(Option<String>,)> = sqlx::query_as(
        "SELECT secret FROM identities WHERE app_id = $1 AND user_id = $2 AND kind = 'password'",
    )
    .bind(app_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row.and_then(|(secret,)| secret))
}

pub async fn set_password(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    user_id: &str,
    hash: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO identities (id, app_id, user_id, kind, secret) VALUES ($1, $2, $3, 'password', $4) \
         ON CONFLICT (user_id) WHERE kind = 'password' DO UPDATE SET secret = EXCLUDED.secret",
    )
    .bind(crypto::new_id("idn"))
    .bind(app_id)
    .bind(user_id)
    .bind(hash)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// The user signed in with a provider account, if one is linked.
pub async fn by_provider(
    db: &PgPool,
    app_id: &str,
    provider: &str,
    subject: &str,
) -> sqlx::Result<Option<User>> {
    sqlx::query_as(&format!(
        "SELECT {} FROM users u JOIN identities i ON i.user_id = u.id \
         WHERE i.app_id = $1 AND i.kind = $2 AND i.provider_subject = $3",
        USER_COLUMNS
            .split(", ")
            .map(|c| format!("u.{}", c.trim()))
            .collect::<Vec<_>>()
            .join(", ")
    ))
    .bind(app_id)
    .bind(provider)
    .bind(subject)
    .fetch_optional(db)
    .await
}

pub async fn link_provider(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    user_id: &str,
    provider: &str,
    subject: &str,
    email: Option<&str>,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO identities (id, app_id, user_id, kind, provider_subject, email, last_used_at) \
         VALUES ($1, $2, $3, $4, $5, $6, now())",
    )
    .bind(crypto::new_id("idn"))
    .bind(app_id)
    .bind(user_id)
    .bind(provider)
    .bind(subject)
    .bind(email)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Remove a sign-in method, refusing to remove the last one. When email codes
/// are on, a verified email counts as a way in.
pub async fn unlink(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
    identity_id: &str,
    email_codes_on: bool,
) -> anyhow::Result<bool> {
    let mut tx = db.begin().await?;
    // Lock the user so two unlinks at once cannot both pass the count.
    let Some((has_verified_email,)): Option<(bool,)> = sqlx::query_as(
        "SELECT email IS NOT NULL AND email_verified FROM users WHERE app_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(app_id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(false);
    };
    let (count,): (i64,) =
        sqlx::query_as("SELECT count(*) FROM identities WHERE app_id = $1 AND user_id = $2")
            .bind(app_id)
            .bind(user_id)
            .fetch_one(&mut *tx)
            .await?;
    let ways_in = count + i64::from(has_verified_email && email_codes_on);
    if ways_in <= 1 {
        return Ok(false);
    }
    let done = sqlx::query("DELETE FROM identities WHERE app_id = $1 AND user_id = $2 AND id = $3")
        .bind(app_id)
        .bind(user_id)
        .bind(identity_id)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 1;
    tx.commit().await?;
    Ok(done)
}

pub async fn mark_verified(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    user_id: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE users SET email_verified = true, updated_at = now() WHERE app_id = $1 AND id = $2",
    )
    .bind(app_id)
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn update_profile(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
    name: Option<&str>,
    image_url: Option<&str>,
) -> sqlx::Result<()> {
    sqlx::query("UPDATE users SET name = $3, image_url = $4, updated_at = now() WHERE app_id = $1 AND id = $2")
        .bind(app_id)
        .bind(user_id)
        .bind(name)
        .bind(image_url)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn delete(db: &PgPool, app_id: &str, user_id: &str) -> sqlx::Result<bool> {
    Ok(
        sqlx::query("DELETE FROM users WHERE app_id = $1 AND id = $2")
            .bind(app_id)
            .bind(user_id)
            .execute(db)
            .await?
            .rows_affected()
            == 1,
    )
}
