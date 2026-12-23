//! Multivrs for Rust: Auth, Database, Storage, Realtime and Mail.
//!
//! ```no_run
//! # async fn run() -> multivrs::Result<()> {
//! # #[derive(serde::Deserialize)] struct Order { id: i64 }
//! let multivrs = multivrs::Multivrs::new(); // reads the MULTIVRS_… variables
//! let orders: Vec<Order> = multivrs
//!     .data()?
//!     .table("orders")
//!     .filter("status", "eq", "paid")
//!     .rows()
//!     .await?;
//! # Ok(()) }
//! ```

mod auth;
#[cfg(feature = "axum")]
pub mod axum;
mod data;
mod error;
mod link;
mod mail;
mod organizations;
mod realtime;
mod storage;
mod webhooks;

use std::sync::{Arc, OnceLock};

pub use auth::{
    ActAs, ActiveOrganization, Actor, Auth, Claims, Import, Imported, List, Needs, Page, Session,
    SignIn, SignInLink, SignInOptions, SkippedPerson, Tokens, User, UserFilter, Users,
};
pub use data::{Changes, Collection, Data, Document, DocumentPage, DocumentQuery, Joining, Order, Query, Table, Test, Totals};
pub use error::{Error, Result};
pub use mail::{Attachment, Email, Mail, Sent};
pub use organizations::Organizations;
pub use realtime::{Message, Pass, PassOptions, Realtime};
pub use storage::{AllowedUpload, File, Files, PutOptions, Storage, UploadRequest, Visibility};
pub use webhooks::{Event, check_signature, verify_webhook};

use link::Link;

/// Settings. What isn't given is read from the variable named beside it.
#[derive(Clone, Default)]
pub struct Config {
    /// `MULTIVRS_AUTH_ISSUER`
    pub auth_issuer: Option<String>,
    /// `MULTIVRS_AUTH_CLIENT_ID`
    pub auth_client_id: Option<String>,
    /// `MULTIVRS_AUTH_SECRET_KEY`
    pub auth_secret_key: Option<String>,
    /// `MULTIVRS_DATABASE_API_URL`
    pub database_url: Option<String>,
    /// `MULTIVRS_DATABASE_SECRET_KEY`
    pub database_key: Option<String>,
    /// `MULTIVRS_PROJECT_KEY`
    pub project_key: Option<String>,
    /// `MULTIVRS_API_KEY`
    pub api_key: Option<String>,
    /// `MULTIVRS_API_URL`
    pub api_url: Option<String>,
}

/// Every product. Make one and clone it: clones share their connections.
#[derive(Clone)]
pub struct Multivrs(Arc<Inner>);

struct Inner {
    config: Config,
    link: Link,
    auth: OnceLock<Auth>,
    realtime: OnceLock<Realtime>,
}

impl Default for Multivrs {
    fn default() -> Self {
        Self::new()
    }
}

impl Multivrs {
    pub fn new() -> Self {
        Self::with(Config::default())
    }

    pub fn with(config: Config) -> Self {
        Self(Arc::new(Inner {
            config,
            link: Link::new(),
            auth: OnceLock::new(),
            realtime: OnceLock::new(),
        }))
    }

    /// Who is signed in, and your users. An error when its settings are missing.
    pub fn auth(&self) -> Result<&Auth> {
        let Inner {
            auth, config, link, ..
        } = &*self.0;
        if let Some(auth) = auth.get() {
            return Ok(auth);
        }
        let made = Auth::new(
            link.clone(),
            need(&config.auth_issuer, "MULTIVRS_AUTH_ISSUER")?,
            need(&config.auth_client_id, "MULTIVRS_AUTH_CLIENT_ID")?,
            get(&config.auth_secret_key, "MULTIVRS_AUTH_SECRET_KEY"),
        );
        Ok(auth.get_or_init(|| made))
    }

    /// Your database: tables, documents and functions.
    pub fn data(&self) -> Result<Data> {
        let Inner { config, link, .. } = &*self.0;
        Ok(Data::new(
            link.clone(),
            &need(&config.database_url, "MULTIVRS_DATABASE_API_URL")?,
            &need(&config.database_key, "MULTIVRS_DATABASE_SECRET_KEY")?,
        ))
    }

    pub fn storage(&self) -> Result<Storage> {
        Ok(Storage::new(
            self.0.link.clone(),
            &self.api(),
            self.project()?,
        ))
    }

    pub fn realtime(&self) -> Result<&Realtime> {
        if let Some(realtime) = self.0.realtime.get() {
            return Ok(realtime);
        }
        let made = Realtime::new(self.0.link.clone(), self.api(), self.project()?);
        Ok(self.0.realtime.get_or_init(|| made))
    }

    pub fn mail(&self) -> Result<Mail> {
        let key = need(&self.0.config.api_key, "MULTIVRS_API_KEY")?;
        Ok(Mail::new(self.0.link.clone(), self.api(), key))
    }

    fn project(&self) -> Result<String> {
        need(&self.0.config.project_key, "MULTIVRS_PROJECT_KEY")
    }

    fn api(&self) -> String {
        get(&self.0.config.api_url, "MULTIVRS_API_URL")
            .unwrap_or_else(|| "https://multivrs.space".into())
            .trim_end_matches('/')
            .to_owned()
    }
}

fn get(given: &Option<String>, name: &str) -> Option<String> {
    given
        .clone()
        .or_else(|| std::env::var(name).ok())
        .filter(|value| !value.is_empty())
}

fn need(given: &Option<String>, name: &str) -> Result<String> {
    get(given, name).ok_or_else(|| Error::setting(name))
}
