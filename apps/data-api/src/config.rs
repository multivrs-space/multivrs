use std::net::SocketAddr;

use anyhow::{Context, bail};

pub struct Config {
    pub listen: SocketAddr,
    /// The dashboard, which knows every database's keys and login.
    pub control_url: String,
    pub control_token: String,
    /// Trusted to sign the database servers' certificates.
    pub database_ca: Option<String>,
    /// What runs functions: a service that does only that, or a program here.
    pub runner_address: Option<String>,
    pub runner_token: Option<String>,
    pub deno: Option<String>,
    /// Only for testing: sign-ins from an issuer on this machine.
    pub allow_local_issuers: bool,
}

fn optional(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let control_url = optional("CONTROL_PLANE_URL").context("CONTROL_PLANE_URL is required")?;
        let allow_local_issuers = optional("DATA_API_ALLOW_LOCAL_ISSUERS").is_some();
        if allow_local_issuers && !control_url.starts_with("http://localhost") {
            bail!("DATA_API_ALLOW_LOCAL_ISSUERS is only for this machine");
        }
        Ok(Self {
            listen: optional("DATA_API_LISTEN")
                .unwrap_or_else(|| "127.0.0.1:4500".into())
                .parse()
                .context("DATA_API_LISTEN must be an address and a port")?,
            control_url: control_url.trim_end_matches('/').to_string(),
            control_token: optional("CONTROL_PLANE_TOKEN")
                .context("CONTROL_PLANE_TOKEN is required")?,
            database_ca: optional("DATA_API_DATABASE_CA"),
            runner_address: optional("DATA_API_RUNNER"),
            runner_token: optional("DATA_API_RUNNER_TOKEN"),
            deno: optional("DATA_API_DENO"),
            allow_local_issuers,
        })
    }
}
