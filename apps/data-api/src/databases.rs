//! Which database a key opens, and connections to it.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context;
use serde::Deserialize;
use sqlx::Connection;
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions, PgSslMode};
use tokio::sync::Mutex;

use crate::config::Config;
use crate::error::{ApiError, ApiResult};

/// How long a key's answer is kept: a deleted key stops working this soon.
const KEEP: Duration = Duration::from_secs(30);
/// Answers kept at once, so made-up keys can't fill the memory.
const MOST_KEYS: usize = 10_000;
/// Connections to one database. Its app shares the same allowance.
const CONNECTIONS: u32 = 5;
const PER_SECOND: u32 = 1_000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    /// Held to the tables' access rules.
    Public,
    /// The owner's own server: everything.
    Secret,
}

/// As the dashboard describes a database.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub password: String,
    pub ssl: bool,
    /// What a public request runs as.
    pub api_role: String,
    /// Whose sign-ins it trusts.
    pub issuer: Option<String>,
    pub audience: Option<String>,
    /// What follows its changes, where live updates have been turned on.
    pub live: Option<LiveLogin>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct LiveLogin {
    pub user: String,
    pub password: String,
}

#[derive(Deserialize)]
struct Answer {
    access: Access,
    login: Login,
}

pub struct Database {
    pub login: Login,
    pub pool: PgPool,
    /// This second, and the requests in it.
    recent: std::sync::Mutex<(Instant, u32)>,
}

impl Database {
    pub fn check_rate(&self) -> ApiResult<()> {
        let mut recent = self
            .recent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if recent.0.elapsed() >= Duration::from_secs(1) {
            *recent = (Instant::now(), 0);
        }
        recent.1 += 1;
        if recent.1 > PER_SECOND {
            return Err(ApiError::TooManyRequests);
        }
        Ok(())
    }
}

type Found = Option<(Access, Arc<Database>)>;

pub struct Databases {
    http: reqwest::Client,
    url: String,
    token: String,
    database_ca: Option<String>,
    keys: Mutex<HashMap<String, (Instant, Found)>>,
    open: Mutex<HashMap<String, Arc<Database>>>,
}

impl Databases {
    pub fn database_ca(&self) -> Option<&str> {
        self.database_ca.as_deref()
    }

    pub fn new(config: &Config) -> anyhow::Result<Self> {
        Ok(Self {
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()?,
            url: format!("{}/api/databases/internal/api", config.control_url),
            token: config.control_token.clone(),
            database_ca: config.database_ca.clone(),
            keys: Mutex::default(),
            open: Mutex::default(),
        })
    }

    /// The database a key opens, and how far.
    pub async fn find(&self, key: &str) -> ApiResult<(Access, Arc<Database>)> {
        const UNKNOWN: ApiError = ApiError::Unauthorized("That API key isn't valid.");
        if key.len() > 100 || !key.contains("k_data_") {
            return Err(UNKNOWN);
        }
        if let Some((at, found)) = self.keys.lock().await.get(key)
            && at.elapsed() < KEEP
        {
            return found.clone().ok_or(UNKNOWN);
        }
        let found = match self.ask(key).await.map_err(|error| {
            tracing::warn!(?error, "the dashboard didn't answer");
            ApiError::Unavailable("The API can't check keys right now. Try again shortly.")
        })? {
            Some(answer) => Some((answer.access, self.open(answer.login).await?)),
            None => None,
        };
        let mut keys = self.keys.lock().await;
        if keys.len() >= MOST_KEYS {
            keys.retain(|_, (at, _)| at.elapsed() < KEEP);
        }
        if keys.len() < MOST_KEYS {
            keys.insert(key.to_string(), (Instant::now(), found.clone()));
        }
        found.ok_or(UNKNOWN)
    }

    async fn ask(&self, key: &str) -> anyhow::Result<Option<Answer>> {
        let response = self
            .http
            .post(&self.url)
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "key": key }))
            .send()
            .await?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Ok(Some(response.error_for_status()?.json().await?))
    }

    /// Every database that has functions, so their schedules are kept from the
    /// moment we start.
    pub async fn with_functions(&self) -> anyhow::Result<Vec<Arc<Database>>> {
        let logins: Vec<Login> = self
            .http
            .get(self.functions_url())
            .bearer_auth(&self.token)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let mut databases = Vec::new();
        for login in logins {
            databases.push(self.open(login).await?);
        }
        Ok(databases)
    }

    /// Tell the dashboard this one has functions from now on.
    pub async fn has_functions(&self, id: &str) -> anyhow::Result<()> {
        self.http
            .post(self.functions_url())
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "databaseId": id }))
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }

    fn functions_url(&self) -> String {
        format!("{}functions", self.url.trim_end_matches("api"))
    }

    /// Connections to a database, made again when its login has changed.
    async fn open(&self, login: Login) -> ApiResult<Arc<Database>> {
        let mut open = self.open.lock().await;
        if let Some(database) = open.get(&login.id)
            && database.login == login
        {
            return Ok(database.clone());
        }
        let options = self.options(&login)?;
        let database = Arc::new(Database {
            pool: PgPoolOptions::new()
                .max_connections(CONNECTIONS)
                .acquire_timeout(Duration::from_secs(5))
                // Nothing stays connected to a database nobody is using.
                .idle_timeout(Duration::from_secs(30))
                // Asking whether it's still there costs a trip, so only when
                // it has been a while.
                .test_before_acquire(false)
                .before_acquire(|connection, found| {
                    Box::pin(async move {
                        Ok(found.idle_for < Duration::from_secs(2)
                            || connection.ping().await.is_ok())
                    })
                })
                .connect_lazy_with(options),
            recent: std::sync::Mutex::new((Instant::now(), 0)),
            login,
        });
        if let Some(old) = open.insert(database.login.id.clone(), database.clone()) {
            tokio::spawn(async move { old.pool.close().await });
        }
        Ok(database)
    }

    fn options(&self, login: &Login) -> anyhow::Result<PgConnectOptions> {
        let mut options = PgConnectOptions::from_str("postgresql://")
            .context("connection options")?
            .host(&login.host)
            .port(login.port)
            .database(&login.database)
            .username(&login.user)
            .password(&login.password)
            .application_name("multivrs-data-api")
            .ssl_mode(match (login.ssl, &self.database_ca) {
                (false, _) => PgSslMode::Disable,
                (true, Some(_)) => PgSslMode::VerifyFull,
                (true, None) => PgSslMode::Require,
            })
            .options([
                ("statement_timeout", "10000"),
                // Statements are remembered, but each is planned for its values.
                ("plan_cache_mode", "force_custom_plan"),
                // With filters too, a search by vector finds as many as asked for.
                ("hnsw.iterative_scan", "strict_order"),
                // How alike a misspelled word has to be, out of 1.
                ("pg_trgm.word_similarity_threshold", "0.3"),
            ]);
        if let Some(path) = &self.database_ca {
            options = options.ssl_root_cert(path);
        }
        Ok(options)
    }
}
