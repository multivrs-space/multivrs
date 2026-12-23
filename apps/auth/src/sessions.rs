use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use sqlx::{FromRow, PgPool};

use crate::apps::App;
use crate::steps::Acting;
use crate::{Client, crypto};

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct Session {
    pub id: String,
    #[serde(skip)]
    pub app_id: String,
    pub user_id: String,
    pub user_agent: Option<String>,
    pub ip: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_active_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    /// Passed a second factor, or a passkey.
    pub two_factor: bool,
    /// The organization they're working in.
    pub organization_id: Option<String>,
    /// Who this really is, when one of the app's own people is acting as the user.
    pub actor: Option<String>,
}

impl Session {
    /// Signed in within the last ten minutes. Asked for before a change that
    /// could hand the account to someone else, when there is no password to ask for.
    pub fn is_recent(&self) -> bool {
        self.actor.is_none() && Utc::now() - self.created_at < Duration::minutes(10)
    }
}

const SESSION_COLUMNS: &str = "id, app_id, user_id, user_agent, ip, created_at, last_active_at, expires_at, two_factor, \
     organization_id, actor";

/// Start a session; returns it with the cookie token (shown once, stored hashed).
pub async fn create(
    db: &PgPool,
    app: &App,
    user_id: &str,
    client: &Client,
    two_factor: bool,
    acting: Option<Acting<'_>>,
) -> sqlx::Result<(Session, String)> {
    let token = crypto::random_token(32);
    let now = Utc::now();
    let settings = &app.settings.session;
    let max = now
        + match acting {
            Some(acting) => Duration::minutes(i64::from(acting.minutes)),
            None => Duration::days(i64::from(settings.max_days.max(1))),
        };
    let idle = (now + Duration::days(i64::from(settings.inactivity_days.max(1)))).min(max);
    let session: Session = sqlx::query_as(&format!(
        "INSERT INTO sessions (id, app_id, user_id, token_hash, user_agent, ip, expires_at, max_expires_at, two_factor, organization_id, actor) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, (SELECT last_organization_id FROM users WHERE id = $3), $10) RETURNING {SESSION_COLUMNS}"
    ))
    .bind(crypto::new_id("sess"))
    .bind(&app.id)
    .bind(user_id)
    .bind(crypto::sha256(token.as_bytes()))
    .bind(
        client
            .user_agent
            .as_deref()
            .map(|ua| ua.chars().take(400).collect::<String>()),
    )
    .bind(&client.ip)
    .bind(idle)
    .bind(max)
    .bind(two_factor)
    .bind(acting.map(|acting| acting.actor))
    .fetch_one(db)
    .await?;
    // That wasn't them.
    if acting.is_some() {
        return Ok((session, token));
    }
    sqlx::query(
        "WITH seen AS (UPDATE users SET last_active_at = now(), last_sign_in_at = now() WHERE id = $1 RETURNING app_id, id) \
         INSERT INTO user_days (app_id, user_id, day) SELECT app_id, id, (now() AT TIME ZONE 'utc')::date FROM seen \
         ON CONFLICT DO NOTHING",
    )
    .bind(user_id)
        .execute(db)
        .await?;
    Ok((session, token))
}

/// This session's user just proved a second factor.
pub async fn mark_two_factor(db: &PgPool, app_id: &str, session_id: &str) -> sqlx::Result<()> {
    sqlx::query("UPDATE sessions SET two_factor = true WHERE app_id = $1 AND id = $2")
        .bind(app_id)
        .bind(session_id)
        .execute(db)
        .await?;
    Ok(())
}

/// A live session from its cookie token, or None.
pub async fn by_token(db: &PgPool, app_id: &str, token: &str) -> sqlx::Result<Option<Session>> {
    sqlx::query_as(&format!(
        "SELECT {SESSION_COLUMNS} FROM sessions WHERE app_id = $1 AND token_hash = $2 \
         AND revoked_at IS NULL AND expires_at > now()"
    ))
    .bind(app_id)
    .bind(crypto::sha256(token.as_bytes()))
    .fetch_optional(db)
    .await
}

pub async fn by_id(db: &PgPool, app_id: &str, id: &str) -> sqlx::Result<Option<Session>> {
    sqlx::query_as(&format!(
        "SELECT {SESSION_COLUMNS} FROM sessions WHERE app_id = $1 AND id = $2 \
         AND revoked_at IS NULL AND expires_at > now()"
    ))
    .bind(app_id)
    .bind(id)
    .fetch_optional(db)
    .await
}

/// Record activity and push the idle expiry forward, never past the maximum.
/// Writes at most once a minute per session.
pub async fn touch(db: &PgPool, app: &App, session_id: &str) -> sqlx::Result<()> {
    let days = i64::from(app.settings.session.inactivity_days.max(1));
    sqlx::query(&format!(
        "UPDATE sessions SET last_active_at = now(), \
         expires_at = LEAST(now() + interval '{days} days', max_expires_at) \
         WHERE app_id = $1 AND id = $2 AND last_active_at < now() - interval '1 minute'"
    ))
    .bind(&app.id)
    .bind(session_id)
    .execute(db)
    .await?;
    sqlx::query(
        "WITH seen AS (UPDATE users SET last_active_at = now() \
            WHERE id = (SELECT user_id FROM sessions WHERE app_id = $1 AND id = $2 AND actor IS NULL) \
            AND (last_active_at IS NULL OR last_active_at < now() - interval '1 minute') RETURNING app_id, id) \
         INSERT INTO user_days (app_id, user_id, day) SELECT app_id, id, (now() AT TIME ZONE 'utc')::date FROM seen \
         ON CONFLICT DO NOTHING",
    )
    .bind(&app.id)
    .bind(session_id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn revoke(db: &PgPool, app_id: &str, session_id: &str) -> sqlx::Result<bool> {
    let done = sqlx::query("UPDATE sessions SET revoked_at = now() WHERE app_id = $1 AND id = $2 AND revoked_at IS NULL")
        .bind(app_id)
        .bind(session_id)
        .execute(db)
        .await?
        .rows_affected()
        == 1;
    sqlx::query("DELETE FROM refresh_tokens WHERE app_id = $1 AND session_id = $2")
        .bind(app_id)
        .bind(session_id)
        .execute(db)
        .await?;
    Ok(done)
}

/// Sign a user out everywhere, optionally keeping one session.
pub async fn revoke_all(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
    keep: Option<&str>,
) -> sqlx::Result<u64> {
    let revoked = sqlx::query(
        "UPDATE sessions SET revoked_at = now() WHERE app_id = $1 AND user_id = $2 AND revoked_at IS NULL \
         AND ($3::text IS NULL OR id <> $3)",
    )
    .bind(app_id)
    .bind(user_id)
    .bind(keep)
    .execute(db)
    .await?
    .rows_affected();
    sqlx::query(
        "DELETE FROM refresh_tokens r USING sessions s WHERE r.session_id = s.id AND s.app_id = $1 \
         AND s.user_id = $2 AND s.revoked_at IS NOT NULL",
    )
    .bind(app_id)
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(revoked)
}

pub async fn list_for_user(db: &PgPool, app_id: &str, user_id: &str) -> sqlx::Result<Vec<Session>> {
    sqlx::query_as(&format!(
        "SELECT {SESSION_COLUMNS} FROM sessions WHERE app_id = $1 AND user_id = $2 \
         AND revoked_at IS NULL AND expires_at > now() ORDER BY last_active_at DESC"
    ))
    .bind(app_id)
    .bind(user_id)
    .fetch_all(db)
    .await
}

/// A new refresh token for a session. One that `rotates` (handed to a
/// browser) is good for a single refresh, which gives the next one.
pub async fn create_refresh_token(
    db: &PgPool,
    app_id: &str,
    session_id: &str,
    rotates: bool,
) -> sqlx::Result<String> {
    let token = format!("rt_{}", crypto::random_token(32));
    sqlx::query(
        "INSERT INTO refresh_tokens (token_hash, app_id, session_id, rotates) VALUES ($1, $2, $3, $4)",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(app_id)
    .bind(session_id)
    .bind(rotates)
    .execute(db)
    .await?;
    Ok(token)
}

/// What a refresh token turned out to be.
pub enum RefreshUse {
    /// Good: the session it belongs to, and whether a new token replaces it.
    Live {
        session_id: String,
        rotates: bool,
    },
    /// A rotating token that was already spent: a copy is in someone's hands.
    Reused {
        session_id: String,
    },
    Unknown,
}

/// Spend a refresh token. A rotating one is marked used here, atomically, so
/// two requests with the same token can't both get through.
pub async fn use_refresh_token(db: &PgPool, app_id: &str, token: &str) -> sqlx::Result<RefreshUse> {
    let hash = crypto::sha256(token.as_bytes());
    let spent: Option<(String,)> = sqlx::query_as(
        "UPDATE refresh_tokens SET used_at = now() \
         WHERE app_id = $1 AND token_hash = $2 AND rotates AND used_at IS NULL RETURNING session_id",
    )
    .bind(app_id)
    .bind(&hash)
    .fetch_optional(db)
    .await?;
    if let Some((session_id,)) = spent {
        // Spent tokens are only worth keeping while a copy could turn up.
        sqlx::query(
            "DELETE FROM refresh_tokens WHERE session_id = $1 AND used_at < now() - interval '1 day'",
        )
        .bind(&session_id)
        .execute(db)
        .await?;
        return Ok(RefreshUse::Live {
            session_id,
            rotates: true,
        });
    }
    let row: Option<(String, bool, bool)> = sqlx::query_as(
        "SELECT session_id, rotates, used_at IS NOT NULL FROM refresh_tokens \
         WHERE app_id = $1 AND token_hash = $2",
    )
    .bind(app_id)
    .bind(&hash)
    .fetch_optional(db)
    .await?;
    Ok(match row {
        Some((session_id, true, true)) => RefreshUse::Reused { session_id },
        Some((session_id, false, _)) => RefreshUse::Live {
            session_id,
            rotates: false,
        },
        _ => RefreshUse::Unknown,
    })
}

/// The live session behind a refresh token.
pub async fn by_refresh_token(
    db: &PgPool,
    app_id: &str,
    token: &str,
) -> sqlx::Result<Option<Session>> {
    sqlx::query_as(&format!(
        "SELECT {} FROM sessions s JOIN refresh_tokens r ON r.session_id = s.id \
         WHERE r.app_id = $1 AND r.token_hash = $2 AND r.used_at IS NULL \
         AND s.revoked_at IS NULL AND s.expires_at > now()",
        SESSION_COLUMNS
            .split(", ")
            .map(|c| format!("s.{c}"))
            .collect::<Vec<_>>()
            .join(", ")
    ))
    .bind(app_id)
    .bind(crypto::sha256(token.as_bytes()))
    .fetch_optional(db)
    .await
}

pub struct CodeGrant {
    pub session_id: String,
    pub redirect_uri: String,
    pub code_challenge: Option<String>,
    pub scope: String,
    pub nonce: Option<String>,
}

pub async fn create_code(
    db: &PgPool,
    app_id: &str,
    session_id: &str,
    redirect_uri: &str,
    code_challenge: Option<&str>,
    scope: &str,
    nonce: Option<&str>,
) -> sqlx::Result<String> {
    let code = format!("ac_{}", crypto::random_token(32));
    sqlx::query(
        "INSERT INTO authorization_codes (code_hash, app_id, session_id, redirect_uri, code_challenge, scope, nonce, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '60 seconds')",
    )
    .bind(crypto::sha256(code.as_bytes()))
    .bind(app_id)
    .bind(session_id)
    .bind(redirect_uri)
    .bind(code_challenge)
    .bind(scope)
    .bind(nonce)
    .execute(db)
    .await?;
    Ok(code)
}

/// Use a code once. A second use revokes the session it was issued for,
/// as RFC 6749 asks, since the code has likely leaked.
pub async fn consume_code(
    db: &PgPool,
    app_id: &str,
    code: &str,
) -> sqlx::Result<Option<CodeGrant>> {
    let mut tx = db.begin().await?;
    type CodeRow = (
        String,
        String,
        Option<String>,
        String,
        Option<String>,
        Option<DateTime<Utc>>,
        bool,
    );
    let row: Option<CodeRow> =
        sqlx::query_as(
            "SELECT session_id, redirect_uri, code_challenge, scope, nonce, used_at, expires_at > now() \
             FROM authorization_codes WHERE app_id = $1 AND code_hash = $2 FOR UPDATE",
        )
        .bind(app_id)
        .bind(crypto::sha256(code.as_bytes()))
        .fetch_optional(&mut *tx)
        .await?;
    let Some((session_id, redirect_uri, code_challenge, scope, nonce, used_at, fresh)) = row else {
        return Ok(None);
    };
    if used_at.is_some() {
        tx.commit().await?;
        revoke(db, app_id, &session_id).await?;
        return Ok(None);
    }
    sqlx::query(
        "UPDATE authorization_codes SET used_at = now() WHERE app_id = $1 AND code_hash = $2",
    )
    .bind(app_id)
    .bind(crypto::sha256(code.as_bytes()))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if !fresh {
        return Ok(None);
    }
    Ok(Some(CodeGrant {
        session_id,
        redirect_uri,
        code_challenge,
        scope,
        nonce,
    }))
}
