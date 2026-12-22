//! People let in by name: the waitlist, and invitations.

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{FromRow, PgPool, Postgres, Transaction};

use crate::apps::App;
use crate::{State, crypto, email};

/// Invitations one app may send in a day, so it can't be used to spam.
pub const DAILY_LIMIT: i64 = 500;

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct Invitation {
    pub id: String,
    pub email: String,
    /// "waiting", "invited" or "joined".
    pub status: String,
    pub requested_at: Option<DateTime<Utc>>,
    pub invited_at: Option<DateTime<Utc>>,
    pub joined_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

/// An address that wasn't invited, and why.
#[derive(Serialize)]
pub struct Skipped {
    pub email: String,
    pub reason: &'static str,
}

const STATUS: &str = "CASE WHEN joined_at IS NOT NULL THEN 'joined' \
    WHEN invited_at IS NOT NULL THEN 'invited' ELSE 'waiting' END";

/// Put an address on the waitlist. False when it was already known.
pub async fn ask(db: &PgPool, app_id: &str, email: &str) -> sqlx::Result<bool> {
    let added = sqlx::query(
        "INSERT INTO invitations (id, app_id, email, requested_at) VALUES ($1, $2, $3, now()) \
         ON CONFLICT (app_id, email) DO NOTHING",
    )
    .bind(crypto::new_id("inv"))
    .bind(app_id)
    .bind(email)
    .execute(db)
    .await?;
    Ok(added.rows_affected() == 1)
}

pub async fn is_invited(db: &PgPool, app_id: &str, email: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM invitations WHERE app_id = $1 AND email = $2 AND invited_at IS NOT NULL)",
    )
    .bind(app_id)
    .bind(email)
    .fetch_one(db)
    .await
}

/// The address an invitation link was sent to.
pub async fn email_for(db: &PgPool, app_id: &str, token: &str) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "SELECT email FROM invitations WHERE app_id = $1 AND token_hash = $2 AND joined_at IS NULL",
    )
    .bind(app_id)
    .bind(crypto::sha256(token.as_bytes()))
    .fetch_optional(db)
    .await
}

/// This address now has an account.
pub async fn joined(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    email: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE invitations SET joined_at = now() WHERE app_id = $1 AND email = lower($2) AND joined_at IS NULL",
    )
    .bind(app_id)
    .bind(email)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn sent_today(db: &PgPool, app_id: &str) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM invitations WHERE app_id = $1 AND invited_at > now() - interval '1 day') \
         + (SELECT count(*) FROM organization_invitations WHERE app_id = $1 AND sent_at > now() - interval '1 day')",
    )
    .bind(app_id)
    .fetch_one(db)
    .await
}

/// Invite an address, or send its invitation again with a new link. False
/// when one went out in the last minute, so a double press sends one email.
pub async fn send(state: &State, app: &App, address: &str) -> anyhow::Result<bool> {
    let token = crypto::random_token(32);
    let row: Option<(bool,)> = sqlx::query_as(
        "INSERT INTO invitations (id, app_id, email, invited_at, token_hash) VALUES ($1, $2, $3, now(), $4) \
         ON CONFLICT (app_id, email) DO UPDATE SET invited_at = now(), token_hash = EXCLUDED.token_hash \
         WHERE invitations.invited_at IS NULL OR invitations.invited_at < now() - interval '1 minute' \
         RETURNING requested_at IS NOT NULL",
    )
    .bind(crypto::new_id("inv"))
    .bind(&app.id)
    .bind(address)
    .bind(crypto::sha256(token.as_bytes()))
    .fetch_optional(&state.db)
    .await?;
    let Some((asked,)) = row else {
        return Ok(false);
    };
    let message = email::invitation(
        app.display_name(),
        asked,
        email::Link {
            url: app
                .settings
                .pages
                .sign_up(&[("invite", &token)])
                .unwrap_or_else(|| format!("{}/sign-up?invite={token}", app.origin(&state.config))),
            color: app.brand_color().into(),
            ink: app.brand_ink().into(),
        },
    );
    email::send(state, app, address, &message).await?;
    Ok(true)
}

#[derive(FromRow, Serialize)]
pub struct Counts {
    pub waiting: i64,
    pub invited: i64,
    pub joined: i64,
}

pub async fn counts(db: &PgPool, app_id: &str) -> sqlx::Result<Counts> {
    sqlx::query_as(&format!(
        "SELECT count(*) FILTER (WHERE s = 'waiting') AS waiting, count(*) FILTER (WHERE s = 'invited') AS invited, \
         count(*) FILTER (WHERE s = 'joined') AS joined \
         FROM (SELECT {STATUS} AS s FROM invitations WHERE app_id = $1) every_one"
    ))
    .bind(app_id)
    .fetch_one(db)
    .await
}

/// One status at a time: the longest waiting first, otherwise the newest.
pub async fn list(
    db: &PgPool,
    app_id: &str,
    status: &str,
    pattern: Option<&str>,
    limit: i64,
    offset: i64,
) -> sqlx::Result<(Vec<Invitation>, i64)> {
    let filter = format!("app_id = $1 AND {STATUS} = $2 AND ($3::text IS NULL OR email LIKE $3)");
    let order = match status {
        "waiting" => "requested_at, id",
        "joined" => "joined_at DESC, id",
        _ => "invited_at DESC, id",
    };
    let rows = sqlx::query_as(&format!(
        "SELECT id, email, {STATUS} AS status, requested_at, invited_at, joined_at, created_at \
         FROM invitations WHERE {filter} ORDER BY {order} LIMIT $4 OFFSET $5"
    ))
    .bind(app_id)
    .bind(status)
    .bind(pattern)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    let total = sqlx::query_scalar(&format!("SELECT count(*) FROM invitations WHERE {filter}"))
        .bind(app_id)
        .bind(status)
        .bind(pattern)
        .fetch_one(db)
        .await?;
    Ok((rows, total))
}

/// Take someone off the list. Their link and their place stop working; an
/// account they already made stays. Returns the address.
pub async fn remove(db: &PgPool, app_id: &str, id: &str) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar("DELETE FROM invitations WHERE app_id = $1 AND id = $2 RETURNING email")
        .bind(app_id)
        .bind(id)
        .fetch_optional(db)
        .await
}
