use std::net::SocketAddr;

use anyhow::{Context, bail};
use base64::Engine;

/// Everything the service reads from its environment, checked at startup.
#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub listen: SocketAddr,
    /// Apps live at `<slug>.<base_domain>`, e.g. `acme.auth.multivrs.space`.
    pub base_domain: String,
    /// `https` in production; `http` for local development.
    pub public_scheme: String,
    /// Port shown in public URLs when it is not the scheme's default.
    pub public_port: Option<u16>,
    pub cookie_secure: bool,
    /// The header our own proxy puts the visitor's address in. Unset, the
    /// connection's address is used. Only name one the proxy overwrites or
    /// adds to: whatever else it passes on, the visitor could have written.
    pub client_ip_header: Option<String>,
    /// Pepper for hashing short codes, so a stolen table cannot be brute-forced offline.
    pub code_secret: Vec<u8>,
    /// AES-256-GCM key for secrets at rest (signing keys, provider secrets).
    pub encryption_key: [u8; 32],
    /// Bearer token for the admin API the Multivrs dashboard calls.
    pub admin_token: String,
    pub email: EmailConfig,
    /// Check new passwords against known breaches (k-anonymity range lookup).
    pub leaked_password_check: bool,
    pub leaked_password_url: String,
    /// Ours, lent to development environments that have none of their own.
    pub dev_google: Option<ProviderCredentials>,
    pub dev_github: Option<ProviderCredentials>,
    /// Where providers send people back when they used ours. It serves every
    /// app, so it isn't one app's address.
    pub shared_origin: String,
    pub provider_urls: ProviderUrls,
}

#[derive(Clone)]
pub struct EmailConfig {
    /// `smtp://host:port`, `smtps://user:pass@host:465`, or `log` to print.
    pub transport: String,
    pub from: String,
}

#[derive(Clone)]
pub struct ProviderCredentials {
    pub client_id: String,
    pub client_secret: String,
}

/// Provider endpoints, overridable so tests can stand in a fake provider.
#[derive(Clone)]
pub struct ProviderUrls {
    pub google_authorize: String,
    pub google_token: String,
    pub google_userinfo: String,
    pub github_authorize: String,
    pub github_token: String,
    pub github_api: String,
}

impl Default for ProviderUrls {
    fn default() -> Self {
        Self {
            google_authorize: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            google_token: "https://oauth2.googleapis.com/token".into(),
            google_userinfo: "https://openidconnect.googleapis.com/v1/userinfo".into(),
            github_authorize: "https://github.com/login/oauth/authorize".into(),
            github_token: "https://github.com/login/oauth/access_token".into(),
            github_api: "https://api.github.com".into(),
        }
    }
}

fn var(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
}

fn required(name: &str) -> anyhow::Result<String> {
    var(name).with_context(|| format!("{name} is not set"))
}

fn flag(name: &str, default: bool) -> bool {
    match var(name).as_deref() {
        Some("1" | "true" | "on" | "yes") => true,
        Some("0" | "false" | "off" | "no") => false,
        _ => default,
    }
}

fn credentials(prefix: &str) -> Option<ProviderCredentials> {
    Some(ProviderCredentials {
        client_id: var(&format!("{prefix}_CLIENT_ID"))?,
        client_secret: var(&format!("{prefix}_CLIENT_SECRET"))?,
    })
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let key_b64 = required("AUTH_ENCRYPTION_KEY")?;
        let key_bytes = base64::engine::general_purpose::STANDARD
            .decode(key_b64.trim())
            .context("AUTH_ENCRYPTION_KEY is not base64")?;
        let encryption_key: [u8; 32] = key_bytes
            .try_into()
            .map_err(|_| anyhow::anyhow!("AUTH_ENCRYPTION_KEY must be 32 bytes"))?;

        let code_secret = required("AUTH_CODE_SECRET")?.into_bytes();
        if code_secret.len() < 32 {
            bail!("AUTH_CODE_SECRET must be at least 32 characters");
        }
        let admin_token = required("AUTH_ADMIN_TOKEN")?;
        if admin_token.len() < 32 {
            bail!("AUTH_ADMIN_TOKEN must be at least 32 characters");
        }

        let public_scheme = var("AUTH_PUBLIC_SCHEME").unwrap_or_else(|| "https".into());
        let mut urls = ProviderUrls::default();
        if let Some(base) = var("AUTH_TEST_PROVIDER_URL") {
            urls = ProviderUrls::fake(&base);
        }

        let base_domain = required("AUTH_BASE_DOMAIN")?.to_ascii_lowercase();

        Ok(Self {
            database_url: required("DATABASE_URL")?,
            listen: var("AUTH_LISTEN")
                .unwrap_or_else(|| "0.0.0.0:4400".into())
                .parse()
                .context("AUTH_LISTEN is not an address")?,
            cookie_secure: flag("AUTH_COOKIE_SECURE", public_scheme == "https"),
            // Google refuses *.localhost, so at home this is plain localhost.
            shared_origin: var("AUTH_SHARED_ORIGIN")
                .unwrap_or_else(|| format!("{public_scheme}://{base_domain}")),
            base_domain,
            public_scheme,
            public_port: var("AUTH_PUBLIC_PORT").and_then(|port| port.parse().ok()),
            client_ip_header: var("AUTH_CLIENT_IP_HEADER").map(|name| name.to_ascii_lowercase()),
            code_secret,
            encryption_key,
            admin_token,
            email: EmailConfig {
                transport: var("AUTH_EMAIL_TRANSPORT").unwrap_or_else(|| "log".into()),
                from: var("AUTH_EMAIL_FROM")
                    .unwrap_or_else(|| "Multivrs Auth <auth@multivrs.space>".into()),
            },
            leaked_password_check: flag("AUTH_LEAKED_PASSWORD_CHECK", true),
            leaked_password_url: var("AUTH_LEAKED_PASSWORD_URL")
                .unwrap_or_else(|| "https://api.pwnedpasswords.com/range".into()),
            dev_google: credentials("AUTH_DEV_GOOGLE"),
            dev_github: credentials("AUTH_DEV_GITHUB"),
            provider_urls: urls,
        })
    }

    /// The public origin of one app, e.g. `https://acme.auth.multivrs.space`.
    pub fn app_origin(&self, slug: &str) -> String {
        match self.public_port {
            Some(port) => format!(
                "{}://{slug}.{}:{port}",
                self.public_scheme, self.base_domain
            ),
            None => format!("{}://{slug}.{}", self.public_scheme, self.base_domain),
        }
    }

    /// The app slug from a Host header, or None when the host is not ours.
    pub fn slug_from_host(&self, host: &str) -> Option<String> {
        let host = host.split(':').next()?.to_ascii_lowercase();
        let slug = host.strip_suffix(&format!(".{}", self.base_domain))?;
        let valid = !slug.is_empty()
            && slug.len() <= 63
            && slug
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        valid.then(|| slug.to_string())
    }
}

impl ProviderUrls {
    /// Every provider endpoint under one base URL, for the test provider.
    pub fn fake(base: &str) -> Self {
        let base = base.trim_end_matches('/');
        Self {
            google_authorize: format!("{base}/google/authorize"),
            google_token: format!("{base}/google/token"),
            google_userinfo: format!("{base}/google/userinfo"),
            github_authorize: format!("{base}/github/authorize"),
            github_token: format!("{base}/github/token"),
            github_api: format!("{base}/github/api"),
        }
    }
}
