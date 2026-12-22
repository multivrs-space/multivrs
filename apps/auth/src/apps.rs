use chrono::{DateTime, Utc};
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
    /// The Multivrs project it is linked to, if any.
    pub project_id: Option<String>,
    pub environment: Environment,
    /// The production side of a development environment; none for production.
    pub production_id: Option<String>,
    pub settings: Json<AppSettings>,
    pub created_at: DateTime<Utc>,
}

/// Each side of an app has its own users, keys and settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum Environment {
    Production,
    /// For building: sends people back to localhost unasked, can borrow our
    /// Google and GitHub credentials, and holds a limited number of people.
    Development,
}

/// How many people a development environment holds.
pub const DEVELOPMENT_USERS: i64 = 100;

/// Per-app settings, edited in the Multivrs dashboard. Every field has a
/// default, so older rows read cleanly as new settings are added.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub methods: Methods,
    pub require_email_verification: bool,
    /// Sign-in links open only in the browser that asked for them.
    pub email_link_same_browser: bool,
    pub two_factor: TwoFactor,
    /// Exact URLs an app may send users back to after signing in.
    pub allowed_redirect_urls: Vec<String>,
    pub restrictions: Restrictions,
    pub session: SessionSettings,
    pub password: PasswordSettings,
    pub branding: Branding,
    /// Set by Multivrs billing, never by the app's owner.
    pub limits: Limits,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Limits {
    /// The account used its plan's emails for the month: sign-in codes and
    /// links pause while another way to sign in is on.
    pub sign_in_emails_paused: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Methods {
    pub password: bool,
    pub email_code: bool,
    /// A link in the email, instead of a code or alongside it.
    pub email_link: bool,
    pub passkey: bool,
    /// People pick a username, and can type it in place of their email.
    pub username: bool,
    pub google: bool,
    pub github: bool,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TwoFactor {
    /// Nobody new can turn it on. People who have it on are still asked.
    Off,
    /// Each person decides.
    #[default]
    Optional,
    /// Nobody reaches the app without it. A passkey counts.
    Required,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignUpMode {
    /// Anyone can sign up (blocklist and disposable-email rules still apply).
    #[default]
    Public,
    /// Only people who were invited, or are on the allowlist, can sign up.
    Restricted,
    /// The same, and everyone else can ask to be let in.
    Waitlist,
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

/// How the sign-in pages are laid out.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Layout {
    /// The form in the middle of a quiet page.
    #[default]
    Centered,
    /// Artwork on one side, the form on the other.
    Split,
    /// Artwork behind the whole page, the form on a card.
    Cover,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Branding {
    pub display_name: Option<String>,
    pub logo_url: Option<String>,
    /// A hex colour such as `#7c3aed`.
    pub primary_color: Option<String>,
    pub layout: Layout,
    /// The artwork of the split and cover layouts. Without one, it's drawn
    /// from the brand colour.
    pub image_url: Option<String>,
    /// Said on the split layout's artwork.
    pub headline: Option<String>,
    pub tagline: Option<String>,
    /// Where "Back to website" goes. Without one, there's no such link.
    pub home_url: Option<String>,
    /// Hide the "Secured by Multivrs" line (paid plans).
    pub hide_badge: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            methods: Methods::default(),
            require_email_verification: true,
            email_link_same_browser: false,
            two_factor: TwoFactor::default(),
            allowed_redirect_urls: Vec::new(),
            restrictions: Restrictions::default(),
            session: SessionSettings::default(),
            password: PasswordSettings::default(),
            branding: Branding::default(),
            limits: Limits::default(),
        }
    }
}

impl App {
    /// The app as its pages behave: no sign-in by email while the account's
    /// emails are paused. Other ways in keep working.
    pub fn with_limits(mut self) -> Self {
        if self.settings.limits.sign_in_emails_paused {
            self.settings.methods.email_code = false;
            self.settings.methods.email_link = false;
        }
        self
    }

    /// What its pages say when email sign-in is paused and nothing else is
    /// on, so people know why the form is gone.
    pub fn paused_notice(&self) -> Option<String> {
        let methods = &self.settings.methods;
        let other = methods.password || methods.passkey || methods.google || methods.github;
        (self.settings.limits.sign_in_emails_paused && !other).then(|| {
            format!(
                "Signing in by email is paused for {} right now. Please try again later.",
                self.display_name()
            )
        })
    }
}

impl Methods {
    /// People can sign in from their inbox, with a code or a link.
    pub fn emails(&self) -> bool {
        self.email_code || self.email_link
    }
}

impl Default for Methods {
    fn default() -> Self {
        Self {
            password: true,
            email_code: true,
            email_link: false,
            passkey: false,
            username: false,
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
    pub fn is_development(&self) -> bool {
        self.environment == Environment::Development
    }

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

const APP_COLUMNS: &str =
    "id, slug, name, owner_account, project_id, environment, production_id, settings, created_at";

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
            .map(|c| format!("a.{}", c.trim()))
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

/// Addresses that would read as Multivrs's own.
const RESERVED_SLUGS: &[&str] = &[
    "accounts",
    "admin",
    "api",
    "auth",
    "dashboard",
    "login",
    "mail",
    "multivrs",
    "security",
    "status",
    "support",
    "www",
];

pub fn valid_slug(slug: &str) -> bool {
    (3..=40).contains(&slug.len())
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && !RESERVED_SLUGS.contains(&slug)
}

pub struct NewApp<'a> {
    pub name: &'a str,
    pub slug: &'a str,
    pub owner_account: &'a str,
    pub project_id: Option<&'a str>,
    /// Set for a development environment.
    pub production_id: Option<&'a str>,
    pub settings: AppSettings,
}

/// Create one environment of an app with its keys. Key values are returned once and never again.
pub async fn create(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    encryption_key: &[u8; 32],
    new: NewApp<'_>,
) -> anyhow::Result<CreatedApp> {
    let id = crypto::new_id("app");
    let environment = match new.production_id {
        Some(_) => Environment::Development,
        None => Environment::Production,
    };
    let app: App = sqlx::query_as(&format!(
        "INSERT INTO apps (id, slug, name, owner_account, project_id, environment, production_id, settings) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {APP_COLUMNS}"
    ))
    .bind(&id)
    .bind(new.slug)
    .bind(new.name)
    .bind(new.owner_account)
    .bind(new.project_id)
    .bind(environment)
    .bind(new.production_id)
    .bind(Json(&new.settings))
    .fetch_one(&mut **tx)
    .await?;
    let publishable_key = insert_key(tx, &id, environment, "publishable").await?;
    let secret_key = insert_key(tx, &id, environment, "secret").await?;
    keys::create_initial(tx, &id, encryption_key).await?;
    Ok(CreatedApp {
        app,
        publishable_key,
        secret_key,
    })
}

pub async fn insert_key(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    app_id: &str,
    environment: Environment,
    kind: &str,
) -> anyhow::Result<String> {
    let who = if kind == "secret" { "sk" } else { "pk" };
    let mode = match environment {
        Environment::Production => "live",
        Environment::Development => "test",
    };
    let value = format!("{who}_{mode}_{}", crypto::random_token(24));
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

/// The other environment of the same app, if it has one.
pub async fn sibling(db: &PgPool, app: &App) -> sqlx::Result<Option<App>> {
    sqlx::query_as(&format!(
        "SELECT {APP_COLUMNS} FROM apps WHERE production_id = $1 OR id = $2"
    ))
    .bind(&app.id)
    .bind(&app.production_id)
    .fetch_optional(db)
    .await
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

impl AppSettings {
    /// Tidy what the dashboard sent and refuse values the service could not
    /// honour. Returns the error code and a message for the person editing.
    pub fn check(&mut self) -> Result<(), (&'static str, String)> {
        let methods = &self.methods;
        if !(methods.password || methods.emails() || methods.google || methods.github) {
            // Passkeys don't count: they're added to an account that exists.
            return Err(("no_methods", "Keep at least one way to sign in.".into()));
        }
        if methods.username && !methods.password {
            return Err((
                "username_needs_password",
                "Usernames are typed with a password. Turn usernames off first, or keep passwords on."
                    .into(),
            ));
        }
        if self.allowed_redirect_urls.len() > 100 {
            return Err((
                "too_many_redirect_urls",
                "Use at most 100 redirect URLs.".into(),
            ));
        }
        for url in &self.allowed_redirect_urls {
            if !redirect_url_ok(url) {
                return Err((
                    "invalid_redirect_url",
                    format!(
                        "{url} is not allowed. Use https, localhost, or an app scheme, without a fragment."
                    ),
                ));
            }
        }
        if !(8..=128).contains(&self.password.min_length) {
            return Err((
                "invalid_password_length",
                "Choose a minimum length from 8 to 128.".into(),
            ));
        }
        let session = &self.session;
        if !(1..=365).contains(&session.inactivity_days) || !(1..=365).contains(&session.max_days) {
            return Err((
                "invalid_session_length",
                "Sessions can last 1 to 365 days.".into(),
            ));
        }
        if session.inactivity_days > session.max_days {
            return Err((
                "invalid_session_length",
                "The inactivity limit can't be longer than the full session.".into(),
            ));
        }
        for list in [
            &mut self.restrictions.allowlist,
            &mut self.restrictions.blocklist,
        ] {
            if list.len() > 1000 {
                return Err((
                    "list_too_long",
                    "A list can hold at most 1,000 entries.".into(),
                ));
            }
            for entry in list.iter_mut() {
                *entry = entry.trim().to_ascii_lowercase();
                let ok = match entry.split_once('@') {
                    // `@domain`, or a full address.
                    Some((_, domain)) => {
                        domain.contains('.')
                            && !domain.contains('@')
                            && !entry.contains(char::is_whitespace)
                    }
                    None => false,
                };
                if !ok {
                    return Err((
                        "invalid_list_entry",
                        format!("{entry} isn't an email address or a domain like @example.com."),
                    ));
                }
            }
        }
        let blank = |value: &mut Option<String>| {
            *value = value
                .take()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty());
        };
        blank(&mut self.branding.display_name);
        blank(&mut self.branding.logo_url);
        blank(&mut self.branding.primary_color);
        blank(&mut self.branding.image_url);
        blank(&mut self.branding.headline);
        blank(&mut self.branding.tagline);
        blank(&mut self.branding.home_url);
        if self
            .branding
            .display_name
            .as_ref()
            .is_some_and(|name| name.chars().count() > 100)
        {
            return Err(("invalid_name", "Use a name up to 100 characters.".into()));
        }
        if self
            .branding
            .primary_color
            .as_deref()
            .is_some_and(|color| !is_hex_color(color))
        {
            return Err(("invalid_color", "Use a hex colour such as #0f766e.".into()));
        }
        let not_https = |value: &Option<String>| {
            value.as_deref().is_some_and(|address| {
                address.len() > 2000
                    || !url::Url::parse(address).is_ok_and(|parsed| parsed.scheme() == "https")
            })
        };
        if not_https(&self.branding.logo_url) {
            return Err(("invalid_logo", "Use an https address for the logo.".into()));
        }
        if not_https(&self.branding.image_url) {
            return Err((
                "invalid_image",
                "Use an https address for the image.".into(),
            ));
        }
        if not_https(&self.branding.home_url) {
            return Err((
                "invalid_home_url",
                "Use an https address for your website.".into(),
            ));
        }
        let longer = |value: &Option<String>, most: usize| {
            value
                .as_ref()
                .is_some_and(|text| text.chars().count() > most)
        };
        if longer(&self.branding.headline, 80) {
            return Err((
                "invalid_headline",
                "Use a headline up to 80 characters.".into(),
            ));
        }
        if longer(&self.branding.tagline, 200) {
            return Err((
                "invalid_tagline",
                "Use a line up to 200 characters under the headline.".into(),
            ));
        }
        Ok(())
    }
}

fn redirect_url_ok(url: &str) -> bool {
    !url.contains('#')
        && url::Url::parse(url).is_ok_and(|parsed| match parsed.scheme() {
            "https" => true,
            "http" => parsed.host_str().is_some_and(local_host),
            scheme => !matches!(scheme, "javascript" | "data" | "file" | "blob" | "vbscript"),
        })
}

/// `http` on this machine, whatever the port.
fn is_local(url: &str) -> bool {
    url::Url::parse(url)
        .is_ok_and(|parsed| parsed.scheme() == "http" && parsed.host_str().is_some_and(local_host))
}

/// Names under .localhost always mean this machine, which lets people try
/// several subdomains at home.
fn local_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1") || host.ends_with(".localhost")
}

/// May a page at this origin call Auth from the browser? Only the app's own
/// sites (where its redirect URLs point), and any local address while it's
/// in development.
pub fn browser_origin_allowed(app: &App, origin: &str) -> bool {
    let Ok(parsed) = url::Url::parse(origin) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let origin = parsed.origin().ascii_serialization();
    (app.is_development() && is_local(&origin))
        || app.settings.allowed_redirect_urls.iter().any(|allowed| {
            url::Url::parse(allowed).is_ok_and(|url| url.origin().ascii_serialization() == origin)
        })
}

/// A redirect URL is allowed only when it matches one the app registered.
/// A development environment also allows any address on this machine.
pub fn redirect_allowed(app: &App, url: &str) -> bool {
    app.settings
        .allowed_redirect_urls
        .iter()
        .any(|allowed| allowed == url)
        || (app.is_development() && !url.contains('#') && is_local(url))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(edit: impl FnOnce(&mut AppSettings)) -> &'static str {
        let mut settings = AppSettings::default();
        edit(&mut settings);
        settings.check().expect_err("should be refused").0
    }

    #[test]
    fn settings_are_tidied_and_checked() {
        let mut settings = AppSettings::default();
        settings.restrictions.allowlist = vec![" @Team.dev ".into(), "Pat@Example.com".into()];
        settings.branding.logo_url = Some("  ".into());
        settings.allowed_redirect_urls = vec![
            "http://localhost:3000/cb".into(),
            "http://app.shop.localhost:3000/cb".into(),
            "myapp://cb".into(),
        ];
        settings.check().unwrap();
        assert_eq!(
            settings.restrictions.allowlist,
            ["@team.dev", "pat@example.com"]
        );
        assert_eq!(settings.branding.logo_url, None);

        assert_eq!(
            refused(|s| {
                s.methods.password = false;
                s.methods.email_code = false;
            }),
            "no_methods"
        );
        assert_eq!(
            refused(|s| {
                s.methods.password = false;
                s.methods.username = true;
            }),
            "username_needs_password"
        );
        for url in [
            "http://example.com/cb",
            "http://notlocalhost/cb",
            "javascript:alert(1)",
            "https://a.co/#x",
            "nope",
        ] {
            assert_eq!(
                refused(|s| s.allowed_redirect_urls = vec![url.into()]),
                "invalid_redirect_url"
            );
        }
        assert_eq!(
            refused(|s| s.password.min_length = 4),
            "invalid_password_length"
        );
        assert_eq!(
            refused(|s| s.session.inactivity_days = 90),
            "invalid_session_length"
        );
        assert_eq!(
            refused(|s| s.restrictions.blocklist = vec!["team".into()]),
            "invalid_list_entry"
        );
        assert_eq!(
            refused(|s| s.branding.primary_color = Some("red".into())),
            "invalid_color"
        );
        assert_eq!(
            refused(|s| s.branding.logo_url = Some("http://a.co/l.png".into())),
            "invalid_logo"
        );
        assert_eq!(
            refused(|s| s.branding.image_url = Some("data:image/png;base64,AA".into())),
            "invalid_image"
        );
        assert_eq!(
            refused(|s| s.branding.home_url = Some("javascript:alert(1)".into())),
            "invalid_home_url"
        );
        assert_eq!(
            refused(|s| s.branding.headline = Some("a".repeat(81))),
            "invalid_headline"
        );
    }

    #[test]
    fn apps_saved_before_layouts_stay_centered() {
        let stored = serde_json::json!({ "branding": { "display_name": "Shop" } });
        let settings: AppSettings = serde_json::from_value(stored).unwrap();
        assert_eq!(settings.branding.layout, Layout::Centered);
    }

    #[test]
    fn addresses_that_read_as_ours_are_reserved() {
        assert!(valid_slug("northwind"));
        assert!(!valid_slug("multivrs") && !valid_slug("www") && !valid_slug("-x-"));
    }
}
