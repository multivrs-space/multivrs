//! Sending through an app's own mail server, from its own address.

use std::time::Duration;

use anyhow::Context;
use chrono::{DateTime, Utc};
use lettre::message::Mailbox;
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Tokio1Executor};
use serde::Serialize;
use sqlx::PgPool;

use super::{Email, compose};
use crate::apps::App;
use crate::{State, crypto, outside};

/// The ones mail servers take sign-ins on. Never 25, which is for relaying.
const PORTS: [i32; 4] = [465, 587, 2465, 2587];

#[derive(Clone, sqlx::FromRow, Serialize)]
pub struct Sender {
    pub host: String,
    pub port: i32,
    pub username: String,
    #[serde(skip)]
    pub password_enc: Vec<u8>,
    pub from_address: String,
    pub failed_at: Option<DateTime<Utc>>,
    pub failure: Option<String>,
}

pub async fn find(db: &PgPool, app_id: &str) -> sqlx::Result<Option<Sender>> {
    sqlx::query_as(
        "SELECT host, port, username, password_enc, from_address, failed_at, failure \
         FROM app_senders WHERE app_id = $1",
    )
    .bind(app_id)
    .fetch_optional(db)
    .await
}

pub async fn save(db: &PgPool, app_id: &str, sender: &Sender) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO app_senders (app_id, host, port, username, password_enc, from_address) \
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (app_id) DO UPDATE SET host = $2, port = $3, \
         username = $4, password_enc = $5, from_address = $6, failed_at = NULL, failure = NULL",
    )
    .bind(app_id)
    .bind(&sender.host)
    .bind(sender.port)
    .bind(&sender.username)
    .bind(&sender.password_enc)
    .bind(&sender.from_address)
    .execute(db)
    .await?;
    Ok(())
}

/// What's wrong with these details, in words for whoever typed them.
pub async fn check(state: &State, sender: &Sender) -> Result<(), String> {
    if !PORTS.contains(&sender.port) && !state.config.allow_local_urls {
        return Err("Use port 465 or 587.".into());
    }
    if sender.username.is_empty() || sender.username.len() > 300 {
        return Err("Enter the username for this server.".into());
    }
    address(state, sender)
        .await
        .map(|_| ())
        .map_err(|_| "We couldn't find that mail server. Check its address.".into())
}

/// Looked up here and connected to by number, so the name can't point
/// somewhere else in between.
async fn address(state: &State, sender: &Sender) -> anyhow::Result<std::net::SocketAddr> {
    let port = u16::try_from(sender.port)?;
    let local = state.config.allow_local_urls;
    tokio::time::timeout(
        Duration::from_secs(5),
        tokio::net::lookup_host((sender.host.as_str(), port)),
    )
    .await??
    .find(|address| local || outside::is_public(address.ip()))
    .context("not a public address")
}

pub async fn send(
    state: &State,
    app: &App,
    sender: &Sender,
    to: &str,
    email: &Email,
) -> anyhow::Result<()> {
    let address = address(state, sender).await?;
    let password = crypto::decrypt(&state.config.encryption_key, &sender.password_enc)?;
    let transport =
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(address.ip().to_string())
            .port(address.port())
            .timeout(Some(Duration::from_secs(10)));
    // A test's inbox is on this machine, with nothing to protect.
    let transport = if state.config.allow_local_urls && address.ip().is_loopback() {
        transport
    } else {
        let tls = TlsParameters::new(sender.host.clone())?;
        let tls = if matches!(sender.port, 465 | 2465) {
            Tls::Wrapper(tls)
        } else {
            Tls::Required(tls)
        };
        transport.tls(tls).credentials(Credentials::new(
            sender.username.clone(),
            String::from_utf8(password)?,
        ))
    };
    let name = app.settings.emails.from_name.as_deref();
    let from = Mailbox::new(
        Some(name.unwrap_or_else(|| app.display_name()).into()),
        sender.from_address.parse()?,
    );
    let message = compose(app, from, to, email)?;
    transport.build().send(message).await?;
    Ok(())
}

/// Say it in the dashboard: people are getting our address instead of theirs.
pub async fn failed(db: &PgPool, app_id: &str, error: &anyhow::Error) {
    let reason: String = error.to_string().chars().take(300).collect();
    let noted =
        sqlx::query("UPDATE app_senders SET failed_at = now(), failure = $2 WHERE app_id = $1")
            .bind(app_id)
            .bind(reason)
            .execute(db)
            .await;
    if let Err(error) = noted {
        tracing::warn!(?error, "note sender failure");
    }
}
