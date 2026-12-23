//! Bringing people over from another sign-in service, with the passwords they
//! have. Nobody hears about it: no emails, no webhooks.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::apps::{App, DEVELOPMENT_USERS};
use crate::error::{ApiError, ApiResult};
use crate::organizations::bad;
use crate::providers::Provider;
use crate::users::{self, metadata_ok, normalize_email};
use crate::{State, crypto, invitations, second_factor};

pub const BATCH: usize = 100;

#[derive(Deserialize)]
pub struct Body {
    pub users: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Person {
    /// Their id where they came from.
    external_id: Option<String>,
    email: Option<String>,
    /// Only when the last service had proof of it.
    #[serde(default)]
    email_verified: bool,
    username: Option<String>,
    name: Option<String>,
    image_url: Option<String>,
    public_metadata: Option<Value>,
    private_metadata: Option<Value>,
    unsafe_metadata: Option<Value>,
    created_at: Option<DateTime<Utc>>,
    /// bcrypt, Argon2 or Better Auth's.
    password_hash: Option<String>,
    /// An authenticator app's key, as they'd type it.
    totp_secret: Option<String>,
    #[serde(default)]
    identities: Vec<Identity>,
    #[serde(default)]
    banned: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    provider: String,
    /// The provider's own id for them.
    subject: String,
    email: Option<String>,
}

#[derive(Serialize)]
pub struct Skipped {
    /// Which one in the list, from 0.
    index: usize,
    email: Option<Value>,
    external_id: Option<Value>,
    reason: String,
}

#[derive(Serialize)]
pub struct Imported {
    pub created: Vec<Made>,
    pub skipped: Vec<Skipped>,
}

#[derive(Serialize)]
pub struct Made {
    index: usize,
    id: String,
    external_id: Option<String>,
}

/// Each one is in whole or not at all, and one that can't be doesn't stop
/// the others.
pub async fn run(state: &State, app: &App, body: Body) -> ApiResult<Imported> {
    if body.users.is_empty() || body.users.len() > BATCH {
        let message = format!("Send from 1 to {BATCH} people at a time.");
        return Err(ApiError::BadRequest("invalid_users", message));
    }
    if app.is_development() {
        let people: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE app_id = $1")
            .bind(&app.id)
            .fetch_one(&state.db)
            .await?;
        if people + body.users.len() as i64 > DEVELOPMENT_USERS {
            return Err(bad(
                "development_full",
                "A development environment holds up to 100 people. Import into production instead.",
            ));
        }
    }
    let mut done = Imported {
        created: Vec::new(),
        skipped: Vec::new(),
    };
    for (index, raw) in body.users.into_iter().enumerate() {
        let (email, external_id) = (raw.get("email").cloned(), raw.get("external_id").cloned());
        let result = match serde_json::from_value::<Person>(raw) {
            Ok(person) => one(state, app, person).await?,
            Err(error) => Err(error.to_string()),
        };
        match result {
            Ok((id, external_id)) => done.created.push(Made {
                index,
                id,
                external_id,
            }),
            Err(reason) => done.skipped.push(Skipped {
                index,
                email,
                external_id,
                reason,
            }),
        }
    }
    Ok(done)
}

type Added = (String, Option<String>);

/// The inner error says why this one can't be.
async fn one(state: &State, app: &App, person: Person) -> ApiResult<Result<Added, String>> {
    macro_rules! no {
        ($why:expr) => {
            return Ok(Err($why.into()))
        };
    }
    let email = match person.email.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(typed) => match normalize_email(typed) {
            Some(email) => Some(email),
            None => no!("That isn't an email address."),
        },
    };
    let username = match person.username.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(typed) => match users::normalize_username(typed) {
            Ok(username) => Some(username),
            Err(reason) => no!(reason),
        },
    };
    if email.is_none() && username.is_none() && person.identities.is_empty() {
        no!("They need an email address, a username or a provider account.");
    }
    let external_id = person.external_id.filter(|id| !id.is_empty());
    if external_id.as_ref().is_some_and(|id| id.len() > 200) {
        no!("Use an external_id up to 200 characters.");
    }
    let given = [
        &person.public_metadata,
        &person.private_metadata,
        &person.unsafe_metadata,
    ];
    if !given.into_iter().flatten().all(metadata_ok) {
        no!("Metadata has to be a JSON object under 8 KB.");
    }
    if let Some(hash) = &person.password_hash
        && let Err(reason) = crypto::importable(hash)
    {
        no!(reason);
    }
    let totp = match person.totp_secret.as_deref() {
        None | Some("") => None,
        Some(typed) => match second_factor::from_base32(typed) {
            Some(secret) if (10..=64).contains(&secret.len()) => Some(secret),
            _ => no!("That totp_secret isn't one an authenticator app would take."),
        },
    };
    for identity in &person.identities {
        if Provider::find(&app.settings, &identity.provider).is_none() {
            no!(format!("There's no provider called {}.", identity.provider));
        }
        if identity.subject.is_empty() || identity.subject.len() > 255 {
            no!("Each provider account needs the provider's own id for them.");
        }
    }
    let image = person
        .image_url
        .filter(|url| url.starts_with("https://") && url.len() <= 2048);
    let name: Option<String> = person.name.map(|name| name.chars().take(100).collect());

    let id = crypto::new_id("user");
    let added = async {
        let mut tx = state.db.begin().await?;
        sqlx::query("SELECT set_config('multivrs.importing', 'on', true)")
            .execute(&mut *tx)
            .await?;
        if let Some(email) = &email {
            invitations::joined(&mut tx, &app.id, email).await?;
        }
        sqlx::query(
            "INSERT INTO users (id, app_id, external_id, email, email_verified, username, name, image_url, \
             public_metadata, private_metadata, unsafe_metadata, banned, created_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9, '{}'::jsonb), coalesce($10, '{}'::jsonb), \
             coalesce($11, '{}'::jsonb), $12, least(coalesce($13, now()), now()))",
        )
        .bind(&id)
        .bind(&app.id)
        .bind(&external_id)
        .bind(&email)
        .bind(person.email_verified && email.is_some())
        .bind(&username)
        .bind(&name)
        .bind(&image)
        .bind(&person.public_metadata)
        .bind(&person.private_metadata)
        .bind(&person.unsafe_metadata)
        .bind(person.banned)
        .bind(person.created_at)
        .execute(&mut *tx)
        .await?;
        if let Some(hash) = &person.password_hash {
            users::set_password(&mut tx, &app.id, &id, hash).await?;
        }
        for identity in &person.identities {
            let Identity {
                provider,
                subject,
                email,
            } = identity;
            users::link_provider(&mut tx, &app.id, &id, provider, subject, email.as_deref())
                .await?;
        }
        if let Some(secret) = &totp {
            let sealed = crypto::encrypt(&state.config.encryption_key, secret)?;
            sqlx::query(
                "INSERT INTO totp_factors (user_id, app_id, secret_enc, confirmed_at) VALUES ($1, $2, $3, now())",
            )
            .bind(&id)
            .bind(&app.id)
            .bind(sealed)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        anyhow::Ok(())
    };
    match added.await {
        Ok(()) => Ok(Ok((id, external_id))),
        Err(error) => match error.downcast_ref::<sqlx::Error>() {
            Some(sqlx::Error::Database(taken)) if taken.is_unique_violation() => {
                Ok(Err("Someone here already has that email address, username, external_id or provider account.".into()))
            }
            _ => Err(error.into()),
        },
    }
}
