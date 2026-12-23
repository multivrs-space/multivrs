use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgPool, Postgres, Transaction};

use crate::apps::App;
use crate::providers::Provider;
use crate::{crypto, invitations};

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct User {
    pub id: String,
    #[serde(skip)]
    pub app_id: String,
    /// The app's own id for them, from before they came here.
    pub external_id: Option<String>,
    pub email: Option<String>,
    pub email_verified: bool,
    pub username: Option<String>,
    pub name: Option<String>,
    pub image_url: Option<String>,
    pub public_metadata: Value,
    pub private_metadata: Value,
    pub unsafe_metadata: Value,
    pub banned: bool,
    /// Using the app without an account, for now.
    pub guest: bool,
    pub legal_accepted_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub last_active_at: Option<DateTime<Utc>>,
    pub last_sign_in_at: Option<DateTime<Utc>>,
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

pub const USER_COLUMNS: &str = "id, app_id, external_id, email, email_verified, username, name, image_url, public_metadata, \
    private_metadata, unsafe_metadata, banned, guest, legal_accepted_at, created_at, updated_at, last_active_at, last_sign_in_at";

pub fn normalize_email(email: &str) -> Option<String> {
    let email = email.trim().to_ascii_lowercase();
    let (local, domain) = email.split_once('@')?;
    let valid = !local.is_empty()
        && local.len() <= 64
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !domain.contains('@')
        && email.len() <= 254
        && !email
            .chars()
            .any(|c| c.is_whitespace() || c == '<' || c == '>' || c == '"');
    valid.then_some(email)
}

/// Usernames that would read as the app's own staff.
const RESERVED_USERNAMES: &[&str] = &[
    "admin",
    "administrator",
    "help",
    "moderator",
    "null",
    "official",
    "owner",
    "root",
    "security",
    "staff",
    "support",
    "system",
    "undefined",
];

/// Lowercase a username, or say what's wrong with it.
pub fn normalize_username(username: &str) -> Result<String, &'static str> {
    let username = username.trim().to_ascii_lowercase();
    if !(3..=30).contains(&username.chars().count()) {
        return Err("Choose a username from 3 to 30 characters.");
    }
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    if !username
        .chars()
        .all(|c| plain(c) || matches!(c, '_' | '.' | '-'))
        || !username.starts_with(plain)
        || !username.ends_with(plain)
    {
        return Err(
            "Use letters, numbers, dots, dashes and underscores, starting and ending with a letter or number.",
        );
    }
    if RESERVED_USERNAMES.contains(&username.as_str()) {
        return Err("That username isn't available.");
    }
    Ok(username)
}

pub async fn by_username(db: &PgPool, app_id: &str, username: &str) -> sqlx::Result<Option<User>> {
    sqlx::query_as(&format!(
        "SELECT {USER_COLUMNS} FROM users WHERE app_id = $1 AND lower(username) = lower($2)"
    ))
    .bind(app_id)
    .bind(username)
    .fetch_optional(db)
    .await
}

/// False when someone else has it.
pub async fn set_username(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
    username: &str,
) -> sqlx::Result<bool> {
    let done = sqlx::query(
        "UPDATE users SET username = $3, updated_at = now() WHERE app_id = $1 AND id = $2",
    )
    .bind(app_id)
    .bind(user_id)
    .bind(username)
    .execute(db)
    .await;
    unless_taken(done)
}

/// Whether one row changed; false when a unique value was already taken.
fn unless_taken(done: sqlx::Result<sqlx::postgres::PgQueryResult>) -> sqlx::Result<bool> {
    match done {
        Ok(result) => Ok(result.rows_affected() == 1),
        Err(sqlx::Error::Database(error)) if error.is_unique_violation() => Ok(false),
        Err(error) => Err(error),
    }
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

/// What the app's own server gives a new user.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Given {
    pub name: Option<String>,
    pub public_metadata: Option<Value>,
    pub private_metadata: Option<Value>,
    pub unsafe_metadata: Option<Value>,
}

pub const METADATA_BYTES: usize = 8 * 1024;

pub fn metadata_ok(value: &Value) -> bool {
    value.is_object() && value.to_string().len() <= METADATA_BYTES
}

pub async fn create(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    email: &str,
    email_verified: bool,
    name: Option<&str>,
    image_url: Option<&str>,
    given: &Given,
) -> sqlx::Result<User> {
    invitations::joined(tx, app_id, email).await?;
    sqlx::query_as(&format!(
        "INSERT INTO users (id, app_id, email, email_verified, name, image_url, public_metadata, private_metadata, unsafe_metadata) \
         VALUES ($1, $2, $3, $4, $5, $6, coalesce($7, '{{}}'::jsonb), coalesce($8, '{{}}'::jsonb), coalesce($9, '{{}}'::jsonb)) \
         RETURNING {USER_COLUMNS}"
    ))
    .bind(crypto::new_id("user"))
    .bind(app_id)
    .bind(email)
    .bind(email_verified)
    .bind(given.name.as_deref().or(name))
    .bind(image_url)
    .bind(&given.public_metadata)
    .bind(&given.private_metadata)
    .bind(&given.unsafe_metadata)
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

/// What a user can remove from their account page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WayIn {
    /// A password or a provider account.
    Identity,
    Passkey,
}

/// Remove a way to sign in, refusing when nothing else would let them back
/// in. Methods the app has turned off don't count, and a verified email does
/// while emails can sign people in.
pub async fn remove_way_in(
    db: &PgPool,
    app: &App,
    user_id: &str,
    kind: WayIn,
    id: &str,
) -> anyhow::Result<bool> {
    let methods = &app.settings.methods;
    let mut tx = db.begin().await?;
    // Lock the user so two removals at once cannot both pass the count.
    let Some((verified_email,)): Option<(bool,)> = sqlx::query_as(
        "SELECT email IS NOT NULL AND email_verified FROM users WHERE app_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(&app.id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(false);
    };
    let mut usable: Vec<String> = Provider::on(&app.settings)
        .iter()
        .map(|provider| provider.id().to_string())
        .collect();
    if methods.password {
        usable.push("password".into());
    }
    let (others,): (i64,) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM identities WHERE app_id = $1 AND user_id = $2 AND id <> $3 AND kind = ANY($4)) \
         + (SELECT count(*) FROM passkeys WHERE app_id = $1 AND user_id = $2 AND id <> $3 AND $5)",
    )
    .bind(&app.id)
    .bind(user_id)
    .bind(id)
    .bind(&usable)
    .bind(methods.passkey)
    .fetch_one(&mut *tx)
    .await?;
    if others == 0 && !(verified_email && methods.emails()) {
        return Ok(false);
    }
    let table = match kind {
        WayIn::Identity => "identities",
        WayIn::Passkey => "passkeys",
    };
    let done = sqlx::query(&format!(
        "DELETE FROM {table} WHERE app_id = $1 AND user_id = $2 AND id = $3"
    ))
    .bind(&app.id)
    .bind(user_id)
    .bind(id)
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

/// Move a user to an address they have just proved is theirs. False when
/// another account has it.
pub async fn change_email(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
    email: &str,
) -> sqlx::Result<bool> {
    let done = sqlx::query(
        "UPDATE users SET email = $3, email_verified = true, updated_at = now() WHERE app_id = $1 AND id = $2",
    )
    .bind(app_id)
    .bind(user_id)
    .bind(email)
    .execute(db)
    .await;
    unless_taken(done)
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

/// They agreed to the app's terms.
pub async fn accept_terms(db: impl sqlx::PgExecutor<'_>, user_id: &str) -> sqlx::Result<()> {
    sqlx::query("UPDATE users SET legal_accepted_at = now(), updated_at = now() WHERE id = $1")
        .bind(user_id)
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

/// A page of an app's users, newest first, optionally matching part of an
/// email, name, username or id; with how many match in all.
/// What to list people by.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Sort {
    #[default]
    Joined,
    SignedIn,
}

/// A LIKE pattern for "contains this", or None for an empty search.
pub fn like_pattern(query: Option<&str>) -> Option<String> {
    query.map(str::trim).filter(|q| !q.is_empty()).map(|q| {
        let escaped = q
            .to_lowercase()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        format!("%{escaped}%")
    })
}

pub async fn search(
    db: &PgPool,
    app_id: &str,
    query: Option<&str>,
    (sort, oldest_first): (Sort, bool),
    limit: i64,
    offset: i64,
) -> sqlx::Result<(Vec<User>, i64)> {
    let pattern = like_pattern(query);
    let order = match (sort, oldest_first) {
        (Sort::Joined, false) => "created_at DESC",
        (Sort::Joined, true) => "created_at",
        // People who never signed in go last either way.
        (Sort::SignedIn, false) => "last_sign_in_at DESC NULLS LAST",
        (Sort::SignedIn, true) => "last_sign_in_at NULLS LAST",
    };
    let filter = "app_id = $1 AND ($2::text IS NULL OR lower(email) LIKE $2 OR lower(name) LIKE $2 OR lower(username) LIKE $2 OR lower(id) LIKE $2)";
    let rows = sqlx::query_as(&format!(
        "SELECT {USER_COLUMNS} FROM users WHERE {filter} ORDER BY {order}, id LIMIT $3 OFFSET $4"
    ))
    .bind(app_id)
    .bind(&pattern)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    let total = sqlx::query_scalar(&format!("SELECT count(*) FROM users WHERE {filter}"))
        .bind(app_id)
        .bind(&pattern)
        .fetch_one(db)
        .await?;
    Ok((rows, total))
}

/// Ban or unban someone. A ban also ends every session they have.
pub async fn set_banned(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
    banned: bool,
) -> sqlx::Result<bool> {
    let done = sqlx::query(
        "UPDATE users SET banned = $3, updated_at = now() WHERE app_id = $1 AND id = $2",
    )
    .bind(app_id)
    .bind(user_id)
    .bind(banned)
    .execute(db)
    .await?
    .rows_affected();
    if done > 0 && banned {
        crate::sessions::revoke_all(db, app_id, user_id, None).await?;
    }
    Ok(done > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_are_tidied_and_checked() {
        assert_eq!(normalize_username(" Ada.L-99 ").unwrap(), "ada.l-99");
        for bad in [
            "ab",
            "ada lovelace",
            "_ada",
            "ada.",
            "ad\u{430}",
            "a@b.co",
            "Admin",
        ] {
            assert!(normalize_username(bad).is_err(), "{bad}");
        }
        assert!(normalize_username(&"a".repeat(31)).is_err());
    }
}
