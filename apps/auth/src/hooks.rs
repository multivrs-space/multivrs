//! Asking the app's own server before someone signs up or in. It can say no,
//! and give a new user a name and metadata. Signed like our webhooks.

use std::time::Duration;

use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::apps::App;
use crate::users::{Given, User, metadata_ok};
use crate::{Client, State, audit, crypto, webhooks};

/// Someone is waiting at the other end.
const ANSWER_WITHIN: Duration = Duration::from_secs(5);
const MOST_BYTES: usize = 64 * 1024;
const NO: &str = "You can't sign in to this app right now.";
const UNREACHABLE: &str = "We couldn't check your sign-in just now. Try again in a moment.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    SignUp,
    SignIn,
}

impl Kind {
    pub fn of(name: &str) -> Option<Self> {
        match name {
            "sign_up" => Some(Self::SignUp),
            "sign_in" => Some(Self::SignIn),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::SignUp => "sign_up",
            Self::SignIn => "sign_in",
        }
    }
}

/// The app's server said no. What it holds is for the person to read, and it
/// travels as an error so nothing after it happens.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct Stopped(pub String);

/// What to tell them, when that's what went wrong.
pub fn stopped(error: &anyhow::Error) -> Option<&str> {
    error
        .downcast_ref::<Stopped>()
        .map(|stopped| stopped.0.as_str())
}

#[derive(sqlx::FromRow)]
pub struct Hook {
    pub url: String,
    pub secret_enc: Vec<u8>,
    pub let_in: bool,
}

#[derive(Debug, Deserialize)]
pub struct Reply {
    pub allow: bool,
    pub message: Option<String>,
    #[serde(default)]
    pub user: Given,
}

/// Ask, or say in a few words why there was no answer.
pub async fn call(state: &State, hook: &Hook, kind: Kind, data: Value) -> Result<Reply, String> {
    let now = Utc::now();
    let event = format!("before.{}", kind.as_str());
    let body = json!({ "type": event, "timestamp": now, "data": data }).to_string();
    let id = crypto::new_id("ask");
    let signature = crypto::decrypt(&state.config.encryption_key, &hook.secret_enc)
        .and_then(|secret| webhooks::sign(&String::from_utf8(secret)?, &id, now.timestamp(), &body))
        .map_err(|_| "We couldn't sign it.".to_string())?;
    let asked = state
        .outside
        .post(&hook.url)
        .timeout(ANSWER_WITHIN)
        .header("content-type", "application/json")
        .header("webhook-id", id)
        .header("webhook-timestamp", now.timestamp().to_string())
        .header("webhook-signature", signature)
        .body(body)
        .send();
    let failed = |error: reqwest::Error| match error.is_timeout() {
        true => "It took more than 5 seconds to answer.".to_string(),
        false => "We couldn't connect to it.".to_string(),
    };
    let mut response = asked.await.map_err(failed)?;
    if !response.status().is_success() {
        return Err(format!("It answered with {}.", response.status().as_u16()));
    }
    let mut answer = Vec::new();
    while let Some(piece) = response.chunk().await.map_err(failed)? {
        answer.extend_from_slice(&piece);
        if answer.len() > MOST_BYTES {
            return Err("Its answer was over 64 KB.".into());
        }
    }
    let reply: Reply = serde_json::from_slice(&answer).map_err(|_| {
        r#"Its answer wasn't the JSON we expect, such as {"allow": true}."#.to_string()
    })?;
    let given = [
        &reply.user.public_metadata,
        &reply.user.private_metadata,
        &reply.user.unsafe_metadata,
    ];
    if !given.into_iter().flatten().all(metadata_ok) {
        return Err("Metadata has to be a JSON object under 8 KB.".into());
    }
    Ok(reply)
}

async fn ask(
    state: &State,
    app: &App,
    client: &Client,
    kind: Kind,
    user_id: Option<&str>,
    mut data: Value,
) -> anyhow::Result<Given> {
    let hook: Option<Hook> = sqlx::query_as(
        "SELECT url, secret_enc, let_in FROM hooks WHERE app_id = $1 AND kind = $2 AND enabled",
    )
    .bind(&app.id)
    .bind(kind.as_str())
    .fetch_optional(&state.db)
    .await?;
    let Some(hook) = hook else {
        return Ok(Given::default());
    };
    data["ip"] = json!(client.ip);
    data["user_agent"] = json!(client.user_agent);
    let method = data["method"].clone();
    let email = data["email"].clone();
    let log = async |action: &str, more: Value| {
        audit::log(&state.db, &app.id, user_id, action, client, more).await;
    };
    match call(state, &hook, kind, data).await {
        Ok(reply) if reply.allow => Ok(reply.user),
        Ok(reply) => {
            let said = reply.message.as_deref().map(str::trim).unwrap_or_default();
            let said: String = said.chars().take(200).collect();
            let more = json!({ "kind": kind.as_str(), "method": method, "email": email });
            log("hook.refused", more).await;
            let said = if said.is_empty() { NO.into() } else { said };
            Err(Stopped(said).into())
        }
        Err(problem) => {
            sqlx::query(
                "UPDATE hooks SET last_error = $3, last_error_at = now() WHERE app_id = $1 AND kind = $2",
            )
            .bind(&app.id)
            .bind(kind.as_str())
            .bind(&problem)
            .execute(&state.db)
            .await?;
            let more = json!({ "kind": kind.as_str(), "error": problem, "let_in": hook.let_in });
            log("hook.failed", more).await;
            match hook.let_in {
                true => Ok(Given::default()),
                false => Err(Stopped(UNREACHABLE.into()).into()),
            }
        }
    }
}

/// Before an account is made. What comes back is for the new user.
pub async fn before_sign_up(
    state: &State,
    app: &App,
    client: &Client,
    method: &str,
    email: &str,
    name: Option<&str>,
    username: Option<&str>,
) -> anyhow::Result<Given> {
    let data = json!({ "method": method, "email": email, "name": name, "username": username });
    ask(state, app, client, Kind::SignUp, None, data).await
}

/// Before a session starts. Guests have nothing to check yet.
pub async fn before_sign_in(
    state: &State,
    app: &App,
    client: &Client,
    method: &str,
    user: &User,
) -> anyhow::Result<()> {
    if user.guest {
        return Ok(());
    }
    let data = json!({ "method": method, "email": user.email, "user": user });
    let who = Some(user.id.as_str());
    ask(state, app, client, Kind::SignIn, who, data).await?;
    Ok(())
}
