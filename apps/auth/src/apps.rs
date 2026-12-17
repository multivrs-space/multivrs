use serde::{Deserialize, Serialize};
use sqlx::types::Json;
use sqlx::{FromRow, PgPool};

use crate::crypto;
use crate::keys;

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct App {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub owner_account: String,
    pub settings: Json<AppSettings>,
}

/// Per-app settings, edited in the Multivrs dashboard. Every field has a
/// default, so older rows read cleanly as new settings are added.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub methods: Methods,
    pub require_email_verification: bool,
    /// Exact URLs an app may send users back to after signing in.
    pub allowed_redirect_urls: Vec<String>,
    pub restrictions: Restrictions,
    pub session: SessionSettings,
    pub password: PasswordSettings,
    pub branding: Branding,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Methods {
    pub password: bool,
    pub email_code: bool,
    pub google: bool,
    pub github: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignUpMode {
    /// Anyone can sign up (blocklist and disposable-email rules still apply).
    #[default]
    Public,
    /// Only addresses on the allowlist can sign up.
    Restricted,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Restrictions {
    pub mode: SignUpMode,
    /// Emails or `@domain` entries.
    pub allowlist: Vec<String>,
    pub blocklist: Vec<String>,
    pub block_disposable_emails: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct SessionSettings {
    /// Signed out after this many days without activity.
    pub inactivity_days: u32,
    /// Signed out after this many days, active or not.
    pub max_days: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct PasswordSettings {
    pub min_length: usize,
    pub check_leaked: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Branding {
    pub display_name: Option<String>,
    pub logo_url: Option<String>,
    /// A hex colour such as `#7c3aed`.
    pub primary_color: Option<String>,
    /// Hide the "Secured by Multivrs" line (paid plans).
    pub hide_badge: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            methods: Methods::default(),
            require_email_verification: true,
            allowed_redirect_urls: Vec::new(),
            restrictions: Restrictions::default(),
            session: SessionSettings::default(),
            password: PasswordSettings::default(),
            branding: Branding::default(),
        }
    }
}

impl Default for Methods {
    fn default() -> Self {
        Self {
            password: true,
            email_code: true,
            google: false,
            github: false,
        }
    }
}

impl Default for Restrictions {
    fn default() -> Self {
        Self {
            mode: SignUpMode::Public,
            allowlist: Vec::new(),
            blocklist: Vec::new(),
            block_disposable_emails: true,
        }
    }
}

impl Default for SessionSettings {
    fn default() -> Self {
        Self {
            inactivity_days: 7,
            max_days: 30,
        }
    }
}

impl Default for PasswordSettings {
    fn default() -> Self {
        Self {
            min_length: 8,
            check_leaked: true,
        }
    }
}

impl App {
    pub fn display_name(&self) -> &str {
        self.settings
            .branding
            .display_name
            .as_deref()
            .unwrap_or(&self.name)
    }

    pub fn brand_color(&self) -> &str {
        match self.settings.branding.primary_color.as_deref() {
            Some(color) if is_hex_color(color) => color,
            _ => "#7c3aed",
        }
    }
}

impl App {
    /// Text that reads on the brand colour: white on dark colours, near-black on light ones.
    pub fn brand_ink(&self) -> &'static str {
        let hex = self.brand_color().trim_start_matches('#');
        let expand = |s: &str| u8::from_str_radix(s, 16).unwrap_or(0) as f64 / 255.0;
        let (r, g, b) = if hex.len() == 3 {
            let d: Vec<String> = hex.chars().map(|c| format!("{c}{c}")).collect();
            (expand(&d[0]), expand(&d[1]), expand(&d[2]))
        } else {
            (expand(&hex[0..2]), expand(&hex[2..4]), expand(&hex[4..6]))
        };
        let linear = |c: f64| {
            if c <= 0.03928 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        };
        let luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
        // Pick whichever of white or near-black has the higher contrast.
        if (1.05 / (luminance + 0.05)) >= ((luminance + 0.05) / 0.06) {
            "#ffffff"
        } else {
            "#0a0a0c"
        }
    }
}

fn is_hex_color(value: &str) -> bool {
    let digits = value.strip_prefix('#').unwrap_or("");
    matches!(digits.len(), 3 | 6) && digits.chars().all(|c| c.is_ascii_hexdigit())
}

const APP_COLUMNS: &str = "id, slug, name, owner_account, settings";

pub async fn by_slug(db: &PgPool, slug: &str) -> sqlx::Result<Option<App>> {
    sqlx::query_as(&format!("SELECT {APP_COLUMNS} FROM apps WHERE slug = $1"))
        .bind(slug)
        .fetch_optional(db)
        .await
}

pub async fn by_id(db: &PgPool, id: &str) -> sqlx::Result<Option<App>> {
    sqlx::query_as(&format!("SELECT {APP_COLUMNS} FROM apps WHERE id = $1"))
        .bind(id)
        .fetch_optional(db)
        .await
}

/// The app a publishable or secret key belongs to, if the key is live.
pub async fn by_key(db: &PgPool, kind: &str, key: &str) -> sqlx::Result<Option<App>> {
    sqlx::query_as(&format!(
        "SELECT {} FROM apps a JOIN app_keys k ON k.app_id = a.id \
         WHERE k.key_hash = $1 AND k.kind = $2 AND k.revoked_at IS NULL",
        APP_COLUMNS
            .split(", ")
            .map(|c| format!("a.{c}"))
            .collect::<Vec<_>>()
            .join(", ")
    ))
    .bind(crypto::sha256(key.as_bytes()))
    .bind(kind)
    .fetch_optional(db)
    .await
}

pub struct CreatedApp {
    pub app: App,
    pub publishable_key: String,
    pub secret_key: String,
}

pub fn valid_slug(slug: &str) -> bool {
    (3..=40).contains(&slug.len())
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
}

/// Create an app with its keys. Key values are returned once and never again.
pub async fn create(
    db: &PgPool,
    encryption_key: &[u8; 32],
    name: &str,
    slug: &str,
    owner_account: &str,
    settings: AppSettings,
) -> anyhow::Result<CreatedApp> {
    let id = crypto::new_id("app");
    let mut tx = db.begin().await?;
    let app: App = sqlx::query_as(&format!(
        "INSERT INTO apps (id, slug, name, owner_account, settings) VALUES ($1, $2, $3, $4, $5) RETURNING {APP_COLUMNS}"
    ))
    .bind(&id)
    .bind(slug)
    .bind(name)
    .bind(owner_account)
    .bind(Json(&settings))
    .fetch_one(&mut *tx)
    .await?;
    let publishable_key = insert_key(&mut tx, &id, "publishable").await?;
    let secret_key = insert_key(&mut tx, &id, "secret").await?;
    keys::create_initial(&mut tx, &id, encryption_key).await?;
    tx.commit().await?;
    Ok(CreatedApp {
        app,
        publishable_key,
        secret_key,
    })
}

pub async fn insert_key(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    app_id: &str,
    kind: &str,
) -> anyhow::Result<String> {
    let prefix = if kind == "secret" {
        "sk_live"
    } else {
        "pk_live"
    };
    let value = format!("{prefix}_{}", crypto::random_token(24));
    sqlx::query(
        "INSERT INTO app_keys (id, app_id, kind, key_hash, hint) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(crypto::new_id("key"))
    .bind(app_id)
    .bind(kind)
    .bind(crypto::sha256(value.as_bytes()))
    .bind(&value[value.len() - 4..])
    .execute(&mut **tx)
    .await?;
    Ok(value)
}

pub async fn update_settings(
    db: &PgPool,
    app_id: &str,
    settings: &AppSettings,
) -> sqlx::Result<()> {
    sqlx::query("UPDATE apps SET settings = $2, updated_at = now() WHERE id = $1")
        .bind(app_id)
        .bind(Json(settings))
        .execute(db)
        .await?;
    Ok(())
}

/// A redirect URL is allowed only when it matches one the app registered.
pub fn redirect_allowed(app: &App, url: &str) -> bool {
    app.settings
        .allowed_redirect_urls
        .iter()
        .any(|allowed| allowed == url)
}
