use std::net::SocketAddr;

use anyhow::{Context, bail};
use base64::Engine;

/// Everything the service reads from its environment, checked at startup.
#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub listen: SocketAddr,
    /// Apps live at `<slug>.<base_domain>`, e.g. `acme.auth.multivrs.app`.
    pub base_domain: String,
    /// Where they lived before. Apps set up with one of these keep working
    /// there, tokens and all.
    pub old_base_domains: Vec<String>,
    /// `https` in production; `http` for local development.
    pub public_scheme: String,
    /// Port shown in public URLs when it is not the scheme's default.
    pub public_port: Option<u16>,
    pub cookie_secure: bool,
    /// The header our own proxy puts the visitor's address in. Unset, the
    /// connection's address is used. Only name one the proxy overwrites or
    /// adds to: whatever else it passes on, the visitor could have written.
    pub client_ip_header: Option<String>,
    /// Shared with our edge, which brings visitors from apps' own domains and
    /// says which domain and visitor it is.
    pub proxy_secret: String,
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
    /// Answers DNS questions over https, as JSON.
    pub dns_url: String,
    /// Ours, lent to development environments that have none of their own.
    pub dev_google: Option<ProviderCredentials>,
    pub dev_github: Option<ProviderCredentials>,
    /// Where providers send people back when they used ours. It serves every
    /// app, so it isn't one app's address.
    pub shared_origin: String,
    /// One address that stands in for every known provider, for tests.
    pub test_providers: Option<String>,
    /// Let webhooks and customers' own providers be on this machine. Only
    /// for development and tests.
    pub allow_local_urls: bool,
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

/// Made from the admin token, so there is one secret to keep, not two.
/// `scripts/auth-aws.sh edge` works out the same for the edge.
pub fn proxy_secret(admin_token: &str) -> String {
    let mac = crate::crypto::keyed_hash(admin_token.as_bytes(), &["multivrs-auth-edge"]);
    mac.iter().map(|byte| format!("{byte:02x}")).collect()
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
            old_base_domains: var("AUTH_OLD_BASE_DOMAINS")
                .unwrap_or_default()
                .split(',')
                .map(|name| name.trim().to_ascii_lowercase())
                .filter(|name| !name.is_empty())
                .collect(),
            public_scheme,
            public_port: var("AUTH_PUBLIC_PORT").and_then(|port| port.parse().ok()),
            proxy_secret: proxy_secret(&admin_token),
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
            dns_url: var("AUTH_DNS_URL")
                .unwrap_or_else(|| "https://cloudflare-dns.com/dns-query".into()),
            dev_google: credentials("AUTH_DEV_GOOGLE"),
            dev_github: credentials("AUTH_DEV_GITHUB"),
            test_providers: var("AUTH_TEST_PROVIDER_URL")
                .map(|base| base.trim_end_matches('/').to_string()),
            allow_local_urls: flag("AUTH_ALLOW_LOCAL_URLS", false),
        })
    }

    /// The public origin of one app, e.g. `https://acme.auth.multivrs.app`.
    pub fn app_origin(&self, slug: &str) -> String {
        self.origin_at(&format!("{slug}.{}", self.base_domain))
    }

    /// The same for any name that leads here.
    pub fn origin_at(&self, host: &str) -> String {
        match self.public_port {
            Some(port) => format!("{}://{host}:{port}", self.public_scheme),
            None => format!("{}://{host}", self.public_scheme),
        }
    }

    /// The app slug from a Host header and which of our domains it came to,
    /// or None when the host is not ours.
    pub fn slug_from_host(&self, host: &str) -> Option<(String, String)> {
        let host = host.split(':').next()?.to_ascii_lowercase();
        let (slug, base) = self.base_domains().find_map(|base| {
            let slug = host.strip_suffix(base)?.strip_suffix('.')?;
            Some((slug, base))
        })?;
        let valid = !slug.is_empty()
            && slug.len() <= 63
            && slug
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        valid.then(|| (slug.to_string(), base.to_string()))
    }

    /// Ours, now and before.
    pub fn base_domains(&self) -> impl Iterator<Item = &str> {
        std::iter::once(&self.base_domain)
            .chain(&self.old_base_domains)
            .map(String::as_str)
    }
}
