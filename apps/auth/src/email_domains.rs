//! Joining an organization by email domain. The organization shows a domain
//! is its own with a DNS record; people with a proved address there then join
//! when they sign in, or are offered to.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgPool};

use crate::apps::App;
use crate::error::{ApiError, ApiResult};
use crate::organizations::{By, MANAGE, MEMBER, bad, membership, not_allowed};
use crate::ratelimit::MINUTE;
use crate::{State, crypto, restrictions};

const MOST: i64 = 20;

/// Where anyone can get an address, so nobody can call them their own.
const OPEN_TO_ANYONE: &[&str] = &[
    "aol.com",
    "duck.com",
    "fastmail.com",
    "gmail.com",
    "gmx.com",
    "gmx.de",
    "gmx.net",
    "googlemail.com",
    "hey.com",
    "hotmail.co.uk",
    "hotmail.com",
    "hotmail.fr",
    "icloud.com",
    "live.com",
    "mac.com",
    "mail.com",
    "mail.ru",
    "me.com",
    "msn.com",
    "naver.com",
    "outlook.com",
    "pm.me",
    "proton.me",
    "protonmail.com",
    "qq.com",
    "rocketmail.com",
    "tutanota.com",
    "web.de",
    "yahoo.co.uk",
    "yahoo.com",
    "yahoo.fr",
    "yandex.com",
    "yandex.ru",
    "ymail.com",
    "zoho.com",
    "163.com",
    "126.com",
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum Mode {
    /// They're in the next time they sign in.
    Join,
    /// They're offered to join, and decide.
    #[default]
    Suggest,
}

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct EmailDomain {
    pub id: String,
    pub domain: String,
    pub mode: Mode,
    /// What people who join this way get.
    pub role: String,
    #[serde(skip)]
    token: String,
    pub verified_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    /// The DNS record that proves it.
    #[sqlx(skip)]
    pub record: Option<Record>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Record {
    #[serde(rename = "type")]
    kind: &'static str,
    name: String,
    value: String,
}

const COLUMNS: &str = "id, domain, mode, role, token, verified_at, created_at";

impl EmailDomain {
    fn with_record(mut self) -> Self {
        if self.verified_at.is_none() {
            self.record = Some(Record {
                kind: "TXT",
                name: format!("_multivrs.{}", self.domain),
                value: proof(&self.token),
            });
        }
        self
    }
}

fn proof(token: &str) -> String {
    format!("multivrs-verify={token}")
}

/// Turned on for this app.
pub fn on(app: &App) -> ApiResult<()> {
    if app.settings.organizations.email_domains {
        return Ok(());
    }
    Err(bad(
        "email_domains_off",
        "Joining by email domain is off for this app.",
    ))
}

fn tidy(typed: &str) -> ApiResult<String> {
    let typed = typed.trim().to_ascii_lowercase();
    let domain = typed.strip_prefix('@').unwrap_or(&typed);
    let label = |part: &str| {
        (1..=63).contains(&part.len())
            && !part.starts_with('-')
            && !part.ends_with('-')
            && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    };
    if domain.len() > 200 || !domain.contains('.') || !domain.split('.').all(label) {
        return Err(bad(
            "invalid_domain",
            "Use a domain on its own, such as acme.com.",
        ));
    }
    if OPEN_TO_ANYONE.contains(&domain) || restrictions::is_disposable(domain) {
        return Err(bad(
            "open_domain",
            "Anyone can get an address there, so it can't belong to one organization.",
        ));
    }
    Ok(domain.into())
}

/// Only what this person could have given out by inviting someone.
async fn may(db: &PgPool, app: &App, organization: &str, role: &str, by: By<'_>) -> ApiResult<()> {
    let rules = &app.settings.organizations;
    rules.role_ok(role)?;
    let By::Member(actor) = by else {
        return Ok(());
    };
    let own = membership(db, &app.id, actor, organization).await?;
    let own = own.ok_or(ApiError::NotFound)?.role;
    let manages = rules.permissions_of(&own).iter().any(|p| p == MANAGE);
    if manages && rules.covers(&own, role) {
        return Ok(());
    }
    Err(not_allowed())
}

pub async fn list(db: &PgPool, organization: &str) -> sqlx::Result<Vec<EmailDomain>> {
    let rows: Vec<EmailDomain> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM organization_domains WHERE organization_id = $1 ORDER BY domain"
    ))
    .bind(organization)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(EmailDomain::with_record).collect())
}

async fn find(db: &PgPool, organization: &str, id: &str) -> ApiResult<EmailDomain> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM organization_domains WHERE organization_id = $1 AND id = $2"
    ))
    .bind(organization)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::NotFound)
}

#[derive(Deserialize)]
pub struct New {
    domain: String,
    #[serde(default)]
    mode: Mode,
    role: Option<String>,
}

pub async fn add(
    db: &PgPool,
    app: &App,
    organization: &str,
    new: New,
    by: By<'_>,
) -> ApiResult<EmailDomain> {
    let role = new.role.as_deref().unwrap_or(MEMBER);
    may(db, app, organization, role, by).await?;
    let domain = tidy(&new.domain)?;
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM organization_domains WHERE organization_id = $1")
            .bind(organization)
            .fetch_one(db)
            .await?;
    if count >= MOST {
        return Err(bad(
            "too_many_domains",
            "An organization can have up to 20 domains.",
        ));
    }
    let made: Option<EmailDomain> = sqlx::query_as(&format!(
        "INSERT INTO organization_domains (id, app_id, organization_id, domain, mode, role, token) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (organization_id, domain) DO NOTHING RETURNING {COLUMNS}"
    ))
    .bind(crypto::new_id("odom"))
    .bind(&app.id)
    .bind(organization)
    .bind(domain)
    .bind(new.mode)
    .bind(role)
    .bind(crypto::random_token(18))
    .fetch_optional(db)
    .await?;
    made.map(EmailDomain::with_record)
        .ok_or_else(|| bad("domain_added", "That domain is already on the list."))
}

#[derive(Deserialize)]
pub struct Change {
    mode: Option<Mode>,
    role: Option<String>,
}

pub async fn change(
    db: &PgPool,
    app: &App,
    organization: &str,
    id: &str,
    new: Change,
    by: By<'_>,
) -> ApiResult<EmailDomain> {
    let old = find(db, organization, id).await?;
    let role = new.role.unwrap_or(old.role);
    may(db, app, organization, &role, by).await?;
    sqlx::query("UPDATE organization_domains SET mode = $2, role = $3 WHERE id = $1")
        .bind(id)
        .bind(new.mode.unwrap_or(old.mode))
        .bind(role)
        .execute(db)
        .await?;
    Ok(find(db, organization, id).await?.with_record())
}

pub async fn remove(
    db: &PgPool,
    app: &App,
    organization: &str,
    id: &str,
    by: By<'_>,
) -> ApiResult<String> {
    may(db, app, organization, MEMBER, by).await?;
    let old = find(db, organization, id).await?;
    sqlx::query("DELETE FROM organization_domains WHERE id = $1")
        .bind(id)
        .execute(db)
        .await?;
    Ok(old.domain)
}

/// Look for the record, and turn the domain on when it's there.
pub async fn verify(
    state: &State,
    app: &App,
    organization: &str,
    id: &str,
    by: By<'_>,
) -> ApiResult<EmailDomain> {
    let db = &state.db;
    let found = find(db, organization, id).await?;
    may(db, app, organization, &found.role, by).await?;
    if found.verified_at.is_some() {
        return Ok(found);
    }
    if !state
        .limiter
        .allow(&format!("email-domain:{organization}"), 20, MINUTE)
    {
        return Err(ApiError::TooManyRequests);
    }
    let name = format!("_multivrs.{}", found.domain);
    let seen = txt_records(state, &name).await.map_err(|error| {
        tracing::warn!(?error, "look up a domain's records");
        bad(
            "lookup_failed",
            "We couldn't look up that domain just now. Try again in a moment.",
        )
    })?;
    if !seen.contains(&proof(&found.token)) {
        return Err(bad(
            "record_not_found",
            "We can't see the DNS record yet. New records can take a few minutes to show up.",
        ));
    }
    let done = sqlx::query("UPDATE organization_domains SET verified_at = now() WHERE id = $1")
        .bind(id)
        .execute(db)
        .await;
    match done {
        Err(sqlx::Error::Database(error)) if error.is_unique_violation() => Err(bad(
            "domain_taken",
            "Another organization has already verified that domain.",
        )),
        Err(error) => Err(error.into()),
        Ok(_) => find(db, organization, id).await,
    }
}

async fn txt_records(state: &State, name: &str) -> anyhow::Result<Vec<String>> {
    const TXT: u64 = 16;
    let answer: Value = state
        .http
        .get(&state.config.dns_url)
        .query(&[("name", name), ("type", "TXT")])
        .header("accept", "application/dns-json")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let records = answer["Answer"].as_array().cloned().unwrap_or_default();
    Ok(records
        .iter()
        .filter(|record| record["type"].as_u64() == Some(TXT))
        .filter_map(|record| record["data"].as_str())
        // Long ones come in quoted pieces.
        .map(|data| data.replace("\" \"", "").trim_matches('"').to_string())
        .collect())
}

/// Someone's address, when it's proved and matches a domain `d` they haven't
/// had their turn at.
const MATCH: &str = "FROM users u JOIN organization_domains d ON d.app_id = u.app_id AND d.verified_at IS NOT NULL \
     AND d.domain = substring(lower(u.email) from '[^@]*$') \
     WHERE u.app_id = $1 AND u.id = $2 AND u.email_verified AND NOT u.guest \
     AND NOT EXISTS (SELECT 1 FROM organization_domain_joins j \
        WHERE j.organization_id = d.organization_id AND j.user_id = u.id) \
     AND NOT EXISTS (SELECT 1 FROM organization_members m \
        WHERE m.organization_id = d.organization_id AND m.user_id = u.id)";

async fn enter(
    db: &PgPool,
    app: &App,
    user_id: &str,
    mode: Mode,
    organization: Option<&str>,
) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(&format!(
        "WITH here AS (SELECT d.organization_id, u.id AS user_id, u.app_id, d.role {MATCH} \
            AND d.mode = $3 AND ($4::text IS NULL OR d.organization_id = $4)), \
         turn AS (INSERT INTO organization_domain_joins (organization_id, user_id) \
            SELECT organization_id, user_id FROM here ON CONFLICT DO NOTHING RETURNING organization_id), \
         start AS (UPDATE users SET last_organization_id = (SELECT organization_id FROM turn) \
            WHERE id = $2 AND last_organization_id IS NULL AND EXISTS (SELECT 1 FROM turn)) \
         INSERT INTO organization_members (organization_id, user_id, app_id, role) \
         SELECT h.organization_id, h.user_id, h.app_id, h.role FROM here h JOIN turn USING (organization_id) \
         ON CONFLICT DO NOTHING RETURNING organization_id"
    ))
    .bind(&app.id)
    .bind(user_id)
    .bind(mode)
    .bind(organization)
    .fetch_optional(db)
    .await
}

/// Put someone who is signing in where their address says they belong.
pub async fn join_on_sign_in(
    db: &PgPool,
    app: &App,
    user_id: &str,
) -> sqlx::Result<Option<String>> {
    let rules = &app.settings.organizations;
    if !(rules.enabled && rules.email_domains) {
        return Ok(None);
    }
    enter(db, app, user_id, Mode::Join, None).await
}

#[derive(FromRow, Serialize)]
pub struct Suggestion {
    organization_id: String,
    organization_name: String,
    organization_image_url: Option<String>,
}

/// Organizations someone could join because of their address.
pub async fn suggestions(db: &PgPool, app: &App, user_id: &str) -> sqlx::Result<Vec<Suggestion>> {
    if !app.settings.organizations.email_domains {
        return Ok(Vec::new());
    }
    sqlx::query_as(&format!(
        "SELECT o.id AS organization_id, o.name AS organization_name, o.image_url AS organization_image_url \
         FROM organizations o WHERE o.id IN (SELECT d.organization_id {MATCH} AND d.mode = 'suggest')"
    ))
    .bind(&app.id)
    .bind(user_id)
    .fetch_all(db)
    .await
}

/// Take up a suggestion.
pub async fn accept(db: &PgPool, app: &App, user_id: &str, organization: &str) -> ApiResult<()> {
    on(app)?;
    enter(db, app, user_id, Mode::Suggest, Some(organization))
        .await?
        .map(|_| ())
        .ok_or(ApiError::NotFound)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_domains_someone_can_own() {
        assert_eq!(tidy(" @Acme.com ").unwrap(), "acme.com");
        for bad in [
            "acme",
            "https://acme.com",
            "a@acme.com",
            "gmail.com",
            "mailinator.com",
            "-a.com",
            "a..com",
        ] {
            assert!(tidy(bad).is_err(), "{bad}");
        }
    }
}
