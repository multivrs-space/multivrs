//! People who use an app before making an account. A guest is a user with no
//! way to sign in again: signing up turns the guest into a full account with
//! the same id, so whatever the app stored for them stays theirs.

use serde_json::json;

use crate::apps::{App, DEVELOPMENT_USERS};
use crate::ratelimit::TEN_MINUTES;
use crate::users::{self, USER_COLUMNS, User};
use crate::{Client, State, audit, crypto};

/// Guests who haven't been back for this long are deleted.
pub const KEEP_DAYS: i32 = 30;

/// A new guest. The inner error is for them to read.
pub async fn create(
    state: &State,
    app: &App,
    client: &Client,
) -> anyhow::Result<Result<User, &'static str>> {
    if !app.settings.methods.guest {
        return Ok(Err("Continuing as a guest is turned off for this app."));
    }
    let network = format!("guest:ip:{}", client.key());
    if !state.limiter.allow(&network, 20, TEN_MINUTES) {
        return Ok(Err(
            "Too many guests from this network. Wait a few minutes and try again.",
        ));
    }
    if app.is_development() {
        let people: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE app_id = $1")
            .bind(&app.id)
            .fetch_one(&state.db)
            .await?;
        if people >= DEVELOPMENT_USERS {
            return Ok(Err(
                "This is the app's development version, and it's full. Use the live one instead.",
            ));
        }
    }
    let user: User = sqlx::query_as(&format!(
        "INSERT INTO users (id, app_id, guest) VALUES ($1, $2, true) RETURNING {USER_COLUMNS}"
    ))
    .bind(crypto::new_id("user"))
    .bind(&app.id)
    .fetch_one(&state.db)
    .await?;
    let data = json!({ "method": "guest" });
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "user.created",
        client,
        data,
    )
    .await;
    Ok(Ok(user))
}

/// What someone agreed to as a guest a moment ago isn't asked again when they
/// get an account.
pub async fn carry_terms(state: &State, guest: &User, user: &mut User) -> sqlx::Result<()> {
    let Some(agreed) = guest.legal_accepted_at else {
        return Ok(());
    };
    if user.legal_accepted_at.is_none() && user.id != guest.id {
        sqlx::query("UPDATE users SET legal_accepted_at = $2, updated_at = now() WHERE id = $1")
            .bind(&user.id)
            .bind(agreed)
            .execute(&state.db)
            .await?;
        user.legal_accepted_at = Some(agreed);
    }
    Ok(())
}

/// A guest has just signed in as `user`. If that account was made a moment
/// ago the guest becomes it, id and all; an older account keeps its own id and
/// the app is told, so it can move things over. Returns who they are now.
///
/// Every session the guest had ends either way: whoever else holds one must
/// not find themselves inside a real account.
pub async fn join(
    state: &State,
    app: &App,
    client: &Client,
    guest_id: &str,
    user: User,
) -> anyhow::Result<User> {
    if guest_id == user.id {
        return Ok(user);
    }
    let mut tx = state.db.begin().await?;
    let guest: Option<(bool,)> =
        sqlx::query_as("SELECT guest FROM users WHERE app_id = $1 AND id = $2 FOR UPDATE")
            .bind(&app.id)
            .bind(guest_id)
            .fetch_optional(&mut *tx)
            .await?;
    if guest != Some((true,)) {
        return Ok(user);
    }
    // New since the guest arrived, and never used but for signing in just now.
    // Passkeys hold the account's id, so one with any stays as it is.
    let fresh: bool = sqlx::query_scalar(
        "SELECT NOT u.guest AND u.created_at > g.created_at AND u.created_at > now() - interval '1 day' \
         AND (SELECT count(*) FROM sessions WHERE user_id = u.id) <= 1 \
         AND NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id = u.id) \
         AND NOT EXISTS (SELECT 1 FROM totp_factors WHERE user_id = u.id) \
         FROM users u, users g WHERE u.app_id = $1 AND u.id = $2 AND g.id = $3",
    )
    .bind(&app.id)
    .bind(&user.id)
    .bind(guest_id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE app_id = $1 AND user_id = $2 AND revoked_at IS NULL")
        .bind(&app.id)
        .bind(guest_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM refresh_tokens r USING sessions s WHERE r.session_id = s.id AND s.user_id = $1")
        .bind(guest_id)
        .execute(&mut *tx)
        .await?;
    if !fresh {
        sqlx::query("SELECT enqueue_webhook($1, 'user.guest_joined', $2)")
            .bind(&app.id)
            .bind(json!({ "guest_id": guest_id, "user_id": user.id }))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(user);
    }
    // As it is now, since the caller's copy may be from before a step was done.
    let user: User = sqlx::query_as(&format!(
        "SELECT {USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE"
    ))
    .bind(&user.id)
    .fetch_one(&mut *tx)
    .await?;
    for table in ["identities", "sessions", "pending_sign_ins", "audit_log"] {
        sqlx::query(&format!(
            "UPDATE {table} SET user_id = $1 WHERE user_id = $2"
        ))
        .bind(guest_id)
        .bind(&user.id)
        .execute(&mut *tx)
        .await?;
    }
    // Gone first: an address belongs to one account at a time.
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(&user.id)
        .execute(&mut *tx)
        .await?;
    let now: User = sqlx::query_as(&format!(
        "UPDATE users SET guest = false, email = $2, email_verified = $3, username = $4, name = COALESCE($5, name), \
         image_url = COALESCE($6, image_url), legal_accepted_at = COALESCE($7, legal_accepted_at), \
         last_sign_in_at = now(), updated_at = now() WHERE id = $1 RETURNING {USER_COLUMNS}"
    ))
    .bind(guest_id)
    .bind(&user.email)
    .bind(user.email_verified)
    .bind(&user.username)
    .bind(&user.name)
    .bind(&user.image_url)
    .bind(user.legal_accepted_at)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    audit::log(
        &state.db,
        &app.id,
        Some(guest_id),
        "user.guest_became",
        client,
        json!({}),
    )
    .await;
    Ok(now)
}

/// The guest behind a session, if it's one.
pub async fn behind(state: &State, app: &App, user_id: &str) -> sqlx::Result<Option<String>> {
    let user = users::by_id(&state.db, &app.id, user_id).await?;
    Ok(user.filter(|user| user.guest).map(|user| user.id))
}

/// Delete the ones who never came back.
pub async fn sweep(db: &sqlx::PgPool) -> sqlx::Result<()> {
    sqlx::query(&format!(
        "DELETE FROM users WHERE guest AND COALESCE(last_active_at, created_at) < now() - interval '{KEEP_DAYS} days'"
    ))
    .execute(db)
    .await?;
    Ok(())
}
