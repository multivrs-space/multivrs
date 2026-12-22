//! Passkeys (WebAuthn). Each belongs to the site it was made on: the app's own,
//! or the page Auth serves for it. It always asks for a fingerprint, face or
//! device PIN, so one counts as two factors.

use anyhow::Context;
use chrono::{DateTime, Utc};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::types::Json;
use sqlx::{FromRow, PgPool};
use url::Url;
use uuid::Uuid;
use webauthn_rs::prelude::{
    DiscoverableAuthentication, Passkey, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Webauthn, WebauthnBuilder,
};

use crate::apps::{self, App};
use crate::users::User;
use crate::{State, crypto};

pub const MAX_PER_USER: i64 = 20;
pub const OFF: &str = "Passkeys are turned off for this app.";
/// On a page at an address the app hasn't told us about.
pub const NOT_HERE: &str = "Passkeys can't be used at this address.";

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct SavedPasskey {
    pub id: String,
    pub name: String,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

/// What the browser needs to ask for a passkey, and the token that brings its
/// answer back to the right question.
#[derive(Serialize)]
pub struct Started {
    pub token: String,
    pub options: Value,
}

/// The site asking for a passkey. Browsers only offer one where it was made.
pub struct Site {
    origin: Url,
    /// The name the passkey is kept under.
    host: String,
}

impl Site {
    /// The page Auth serves for this app.
    pub fn live(state: &State, app: &App) -> anyhow::Result<Self> {
        let origin = Url::parse(&app.origin(&state.config))?;
        let host = origin.host_str().context("app address")?.to_string();
        Ok(Self { origin, host })
    }

    /// One of the app's own sites, from the address its page is at. None when
    /// it isn't one of them, or has no name for a passkey to go by.
    pub fn of(app: &App, origin: &str) -> Option<Self> {
        if !apps::browser_origin_allowed(app, origin) {
            return None;
        }
        let origin = Url::parse(origin).ok()?;
        let domain = origin.domain()?;
        // example.com and www.example.com are one site to everyone but a
        // browser. Nothing wider: the rest of a domain may be someone else's.
        let host = domain
            .strip_prefix("www.")
            .filter(|rest| rest.contains('.'))
            .unwrap_or(domain)
            .to_string();
        Some(Self { origin, host })
    }

    fn webauthn(&self, app: &App) -> anyhow::Result<Webauthn> {
        Ok(WebauthnBuilder::new(&self.host, &self.origin)?
            .rp_name(app.display_name())
            .build()?)
    }
}

/// The id a passkey carries for its user: the same one, without the prefix.
fn handle(user_id: &str) -> anyhow::Result<Uuid> {
    let id = user_id.strip_prefix("user_").context("user id prefix")?;
    Ok(Uuid::parse_str(id)?)
}

async fn save_challenge(
    state: &State,
    app: &App,
    user_id: Option<&str>,
    challenge: &impl Serialize,
) -> anyhow::Result<String> {
    let token = crypto::random_token(32);
    sqlx::query(
        "INSERT INTO passkey_challenges (token_hash, app_id, user_id, state, expires_at) \
         VALUES ($1, $2, $3, $4, now() + interval '30 minutes')",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .bind(user_id)
    .bind(serde_json::to_value(challenge)?)
    .execute(&state.db)
    .await?;
    Ok(token)
}

/// Each challenge is used once, right or wrong.
async fn take_challenge<T: DeserializeOwned>(
    state: &State,
    app: &App,
    user_id: Option<&str>,
    token: &str,
) -> anyhow::Result<Option<T>> {
    let row: Option<(Value,)> = sqlx::query_as(
        "DELETE FROM passkey_challenges WHERE token_hash = $1 AND app_id = $2 \
         AND user_id IS NOT DISTINCT FROM $3 AND expires_at > now() RETURNING state",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(row
        .map(|(value,)| serde_json::from_value(value))
        .transpose()?)
}

pub async fn list(db: &PgPool, app_id: &str, user_id: &str) -> sqlx::Result<Vec<SavedPasskey>> {
    sqlx::query_as(
        "SELECT id, name, created_at, last_used_at FROM passkeys WHERE app_id = $1 AND user_id = $2 ORDER BY created_at",
    )
    .bind(app_id)
    .bind(user_id)
    .fetch_all(db)
    .await
}

pub async fn start_adding(
    state: &State,
    app: &App,
    site: &Site,
    user: &User,
) -> anyhow::Result<Started> {
    let existing: Vec<(Json<Passkey>,)> =
        sqlx::query_as("SELECT credential FROM passkeys WHERE app_id = $1 AND user_id = $2")
            .bind(&app.id)
            .bind(&user.id)
            .fetch_all(&state.db)
            .await?;
    let exclude = existing
        .iter()
        .map(|(passkey,)| passkey.cred_id().clone())
        .collect();
    let account = user.email.as_deref().unwrap_or(&user.id);
    let label = user.name.as_deref().unwrap_or(account);
    let (challenge, registration) = site.webauthn(app)?.start_passkey_registration(
        handle(&user.id)?,
        account,
        label,
        Some(exclude),
    )?;
    let mut options = serde_json::to_value(challenge)?;
    // Signing in doesn't ask for an email first, so the passkey itself has to
    // remember whose it is.
    let selection = &mut options["publicKey"]["authenticatorSelection"];
    selection["residentKey"] = "required".into();
    selection["requireResidentKey"] = true.into();
    Ok(Started {
        token: save_challenge(state, app, Some(&user.id), &registration).await?,
        options,
    })
}

#[derive(Deserialize)]
pub struct NewCredential(RegisterPublicKeyCredential);

/// Save a new passkey. False when the browser's answer doesn't check out.
pub async fn finish_adding(
    state: &State,
    app: &App,
    site: &Site,
    user: &User,
    token: &str,
    credential: &NewCredential,
    name: &str,
) -> anyhow::Result<bool> {
    let Some(registration) =
        take_challenge::<PasskeyRegistration>(state, app, Some(&user.id), token).await?
    else {
        return Ok(false);
    };
    let passkey = match site
        .webauthn(app)?
        .finish_passkey_registration(&credential.0, &registration)
    {
        Ok(passkey) => passkey,
        Err(error) => {
            tracing::warn!(?error, "passkey not added");
            return Ok(false);
        }
    };
    let credential_id: &[u8] = passkey.cred_id().as_ref();
    let added = sqlx::query(
        "INSERT INTO passkeys (id, app_id, user_id, credential_id, credential, name) \
         SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT count(*) FROM passkeys WHERE user_id = $3) < $7 \
         ON CONFLICT (app_id, credential_id) DO NOTHING",
    )
    .bind(crypto::new_id("pkey"))
    .bind(&app.id)
    .bind(&user.id)
    .bind(credential_id)
    .bind(Json(&passkey))
    .bind(name)
    .bind(MAX_PER_USER)
    .execute(&state.db)
    .await?
    .rows_affected();
    Ok(added == 1)
}

pub async fn start_sign_in(state: &State, app: &App, site: &Site) -> anyhow::Result<Started> {
    let (challenge, pending) = site.webauthn(app)?.start_discoverable_authentication()?;
    let options = serde_json::to_value(challenge)?;
    Ok(Started {
        token: save_challenge(state, app, None, &pending).await?,
        options,
    })
}

#[derive(Deserialize)]
pub struct Answer(PublicKeyCredential);

/// The user a passkey signs in, or None when it doesn't check out.
pub async fn finish_sign_in(
    state: &State,
    app: &App,
    site: &Site,
    token: &str,
    answer: &Answer,
) -> anyhow::Result<Option<String>> {
    let Some(pending) =
        take_challenge::<DiscoverableAuthentication>(state, app, None, token).await?
    else {
        return Ok(None);
    };
    let webauthn = site.webauthn(app)?;
    let Ok((user_handle, credential_id)) = webauthn.identify_discoverable_authentication(&answer.0)
    else {
        return Ok(None);
    };
    let mut tx = state.db.begin().await?;
    let row: Option<(String, String, Json<Passkey>)> = sqlx::query_as(
        "SELECT id, user_id, credential FROM passkeys WHERE app_id = $1 AND credential_id = $2 FOR UPDATE",
    )
    .bind(&app.id)
    .bind(credential_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, user_id, Json(mut passkey))) = row else {
        return Ok(None);
    };
    if handle(&user_id)? != user_handle {
        return Ok(None);
    }
    let result = match webauthn.finish_discoverable_authentication_v2(&answer.0, pending, &passkey)
    {
        Ok(result) => result,
        Err(error) => {
            tracing::warn!(?error, "passkey refused");
            return Ok(None);
        }
    };
    passkey.update_credential(&result);
    sqlx::query("UPDATE passkeys SET credential = $2, last_used_at = now() WHERE id = $1")
        .bind(&id)
        .bind(Json(&passkey))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Some(user_id))
}
