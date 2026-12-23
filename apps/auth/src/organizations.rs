//! Groups of an app's users: teams, companies, workspaces. The app defines
//! the roles once; each member of an organization has one of them.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{FromRow, PgPool, Postgres, Transaction};

use crate::apps::App;
use crate::error::{ApiError, ApiResult};
use crate::invitations::{self, Skipped};
use crate::users::{self, User};
use crate::{State, crypto, email, restrictions};

/// Has every permission there is, and can't be changed.
pub const ADMIN: &str = "admin";
/// What people get when nobody says otherwise.
pub const MEMBER: &str = "member";
/// Rename the organization and change its picture.
pub const MANAGE: &str = "organization:manage";
/// Invite people, change their roles and take them out.
pub const MANAGE_MEMBERS: &str = "members:manage";

/// Addresses one request may invite.
pub const BATCH: usize = 50;
const INVITATION_DAYS: i32 = 30;
/// How many one person may make, so sign-ups can't fill an app with them.
const MOST_MADE: i64 = 50;
/// Permissions travel in every token, which lives in a cookie of up to 4 KB.
const MOST_PERMISSIONS: usize = 30;

// ---------------------------------------------------------------- settings

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub enabled: bool,
    /// People can make their own, not only the app's servers.
    pub people_can_create: bool,
    /// The app's own permissions, such as `invoices:write`.
    pub permissions: Vec<String>,
    /// Besides admin and member. One called `member` says what members can do.
    pub roles: Vec<Role>,
    /// People can join by the domain of their address, once it's proved.
    pub email_domains: bool,
    /// Groups inside an organization.
    pub teams: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Role {
    pub key: String,
    pub name: String,
    pub permissions: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            people_can_create: true,
            permissions: Vec::new(),
            roles: Vec::new(),
            email_domains: false,
            teams: false,
        }
    }
}

fn key_ok(key: &str) -> bool {
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '-');
    (2..=40).contains(&key.len())
        && key
            .split(':')
            .all(|p| !p.is_empty() && p.chars().all(plain))
}

impl Settings {
    pub fn check(&mut self, claims: &Map<String, Value>) -> Result<(), (&'static str, String)> {
        if self.enabled && claims.contains_key("org") {
            return Err((
                "invalid_claims",
                "“org” holds the person's organization. Use another name for your claim.".into(),
            ));
        }
        self.permissions
            .retain(|key| key != MANAGE && key != MANAGE_MEMBERS);
        self.permissions.sort();
        self.permissions.dedup();
        if self.permissions.len() > MOST_PERMISSIONS {
            let message = format!("Use up to {MOST_PERMISSIONS} permissions.");
            return Err(("too_many_permissions", message));
        }
        if let Some(bad) = self.permissions.iter().find(|key| !key_ok(key)) {
            return Err((
                "invalid_permission",
                format!(
                    "“{bad}” can't be a permission. Use lowercase letters, numbers, dashes and colons, like invoices:write."
                ),
            ));
        }
        if self.roles.len() > 10 {
            return Err(("too_many_roles", "Use up to 10 roles.".into()));
        }
        let known = self.all_permissions();
        for at in 0..self.roles.len() {
            let taken = self.roles[..at].iter().any(|r| r.key == self.roles[at].key);
            let role = &mut self.roles[at];
            role.name = role.name.trim().to_string();
            if !key_ok(&role.key) || role.key.contains(':') || role.key == ADMIN || taken {
                return Err((
                    "invalid_role",
                    format!(
                        "“{}” can't be a role. Use lowercase letters, numbers and dashes, and a name no other role has.",
                        role.key
                    ),
                ));
            }
            if role.name.is_empty() || role.name.chars().count() > 40 {
                return Err((
                    "invalid_role",
                    "Give each role a name, up to 40 characters.".into(),
                ));
            }
            role.permissions.retain(|key| known.contains(key));
            role.permissions.sort();
            role.permissions.dedup();
        }
        Ok(())
    }

    fn all_permissions(&self) -> Vec<String> {
        [MANAGE, MANAGE_MEMBERS]
            .map(String::from)
            .into_iter()
            .chain(self.permissions.iter().cloned())
            .collect()
    }

    /// Every role, admin first.
    pub fn all_roles(&self) -> Vec<Role> {
        let mut roles = vec![Role {
            key: ADMIN.into(),
            name: "Admin".into(),
            permissions: self.all_permissions(),
        }];
        if !self.roles.iter().any(|role| role.key == MEMBER) {
            roles.push(Role {
                key: MEMBER.into(),
                name: "Member".into(),
                permissions: Vec::new(),
            });
        }
        roles.extend(self.roles.iter().cloned());
        roles
    }

    /// What a role allows. One the app has since removed allows nothing.
    pub fn permissions_of(&self, role: &str) -> Vec<String> {
        let found = self.all_roles().into_iter().find(|r| r.key == role);
        found.map(|role| role.permissions).unwrap_or_default()
    }

    pub fn role_ok(&self, role: &str) -> ApiResult<()> {
        if self.all_roles().iter().any(|known| known.key == role) {
            return Ok(());
        }
        Err(bad("unknown_role", "There's no role with that name."))
    }

    /// Nobody can hand out, or take away, more than they have themselves.
    pub fn covers(&self, own: &str, other: &str) -> bool {
        if own == ADMIN || other == ADMIN {
            return own == ADMIN;
        }
        let own = self.permissions_of(own);
        self.permissions_of(other).iter().all(|p| own.contains(p))
    }
}

pub fn bad(code: &'static str, message: &str) -> ApiError {
    ApiError::BadRequest(code, message.into())
}

/// Off by default, and an app that never turned them on has none.
pub fn on(app: &App) -> ApiResult<()> {
    if app.settings.organizations.enabled {
        return Ok(());
    }
    Err(bad(
        "organizations_off",
        "Organizations are off for this app.",
    ))
}

// ---------------------------------------------------------------- reading

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct Organization {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub image_url: Option<String>,
    pub public_metadata: Value,
    pub private_metadata: Value,
    pub members: i64,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const COLUMNS: &str = "o.id, o.slug, o.name, o.image_url, o.public_metadata, o.private_metadata, \
    (SELECT count(*) FROM organization_members c WHERE c.organization_id = o.id) AS members, \
    o.created_by, o.created_at, o.updated_at";

/// One person's place in an organization.
#[derive(Clone, Debug, FromRow)]
pub struct Membership {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub image_url: Option<String>,
    pub public_metadata: Value,
    pub role: String,
    /// The short names of the teams they're in.
    pub teams: Vec<String>,
}

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct Member {
    pub user_id: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub image_url: Option<String>,
    pub role: String,
    pub teams: Vec<String>,
    pub joined_at: DateTime<Utc>,
}

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct Invitation {
    pub id: String,
    pub organization_id: String,
    pub organization_name: String,
    pub organization_image_url: Option<String>,
    pub email: String,
    pub role: String,
    pub sent_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

const INVITATION: &str = "SELECT i.id, i.organization_id, o.name AS organization_name, \
    o.image_url AS organization_image_url, i.email, i.role, i.sent_at, i.expires_at \
    FROM organization_invitations i JOIN organizations o ON o.id = i.organization_id";

/// By its id or its slug.
pub async fn find(db: &PgPool, app_id: &str, id: &str) -> ApiResult<Organization> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM organizations o WHERE o.app_id = $1 AND (o.id = $2 OR o.slug = $2)"
    ))
    .bind(app_id)
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::NotFound)
}

pub async fn list(
    db: &PgPool,
    app_id: &str,
    query: Option<&str>,
    limit: i64,
    offset: i64,
) -> sqlx::Result<(Vec<Organization>, i64)> {
    let pattern = users::like_pattern(query);
    let filter = "o.app_id = $1 AND ($2::text IS NULL OR lower(o.name) LIKE $2 OR o.slug LIKE $2 OR o.id LIKE $2)";
    let rows = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM organizations o WHERE {filter} ORDER BY o.created_at DESC, o.id LIMIT $3 OFFSET $4"
    ))
    .bind(app_id)
    .bind(&pattern)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    let total = sqlx::query_scalar(&format!(
        "SELECT count(*) FROM organizations o WHERE {filter}"
    ))
    .bind(app_id)
    .bind(&pattern)
    .fetch_one(db)
    .await?;
    Ok((rows, total))
}

/// The short names of the teams member `m` is in.
const TEAMS: &str = "ARRAY(SELECT t.slug FROM organization_team_members x JOIN organization_teams t ON t.id = x.team_id \
    WHERE x.organization_id = m.organization_id AND x.user_id = m.user_id ORDER BY t.slug) AS teams";

const MEMBERSHIP: &str = "SELECT o.id, o.slug, o.name, o.image_url, o.public_metadata, m.role, \
    ARRAY(SELECT t.slug FROM organization_team_members x JOIN organization_teams t ON t.id = x.team_id \
        WHERE x.organization_id = m.organization_id AND x.user_id = m.user_id ORDER BY t.slug) AS teams \
    FROM organization_members m JOIN organizations o ON o.id = m.organization_id \
    WHERE m.app_id = $1 AND m.user_id = $2";

/// The organizations someone is in.
pub async fn of(db: &PgPool, app_id: &str, user_id: &str) -> sqlx::Result<Vec<Membership>> {
    sqlx::query_as(&format!("{MEMBERSHIP} ORDER BY lower(o.name), o.id"))
        .bind(app_id)
        .bind(user_id)
        .fetch_all(db)
        .await
}

pub async fn membership(
    db: &PgPool,
    app_id: &str,
    user_id: &str,
    organization: &str,
) -> sqlx::Result<Option<Membership>> {
    sqlx::query_as(&format!("{MEMBERSHIP} AND o.id = $3"))
        .bind(app_id)
        .bind(user_id)
        .bind(organization)
        .fetch_optional(db)
        .await
}

pub async fn members(
    db: &PgPool,
    organization: &str,
    query: Option<&str>,
    limit: i64,
    offset: i64,
) -> sqlx::Result<(Vec<Member>, i64)> {
    let pattern = users::like_pattern(query);
    let filter = "m.organization_id = $1 AND ($2::text IS NULL OR lower(u.email) LIKE $2 OR lower(u.name) LIKE $2)";
    let from = "FROM organization_members m JOIN users u ON u.id = m.user_id WHERE";
    let rows = sqlx::query_as(&format!(
        "SELECT m.user_id, u.email, u.name, u.image_url, m.role, {TEAMS}, m.created_at AS joined_at \
         {from} {filter} ORDER BY m.created_at, m.user_id LIMIT $3 OFFSET $4"
    ))
    .bind(organization)
    .bind(&pattern)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    let total = sqlx::query_scalar(&format!("SELECT count(*) {from} {filter}"))
        .bind(organization)
        .bind(&pattern)
        .fetch_one(db)
        .await?;
    Ok((rows, total))
}

/// Still open, newest first.
pub async fn invitations(db: &PgPool, organization: &str) -> sqlx::Result<Vec<Invitation>> {
    sqlx::query_as(&format!(
        "{INVITATION} WHERE i.organization_id = $1 AND i.expires_at > now() ORDER BY i.sent_at DESC, i.id LIMIT 500"
    ))
    .bind(organization)
    .fetch_all(db)
    .await
}

/// Waiting for this person: only at an address they've proved is theirs.
pub async fn waiting_for(db: &PgPool, app_id: &str, user: &User) -> sqlx::Result<Vec<Invitation>> {
    let Some(email) = proved_email(user) else {
        return Ok(Vec::new());
    };
    sqlx::query_as(&format!(
        "{INVITATION} WHERE i.app_id = $1 AND i.email = $2 AND i.expires_at > now() ORDER BY i.sent_at DESC LIMIT 50"
    ))
    .bind(app_id)
    .bind(email)
    .fetch_all(db)
    .await
}

fn proved_email(user: &User) -> Option<String> {
    let email = user.email.as_deref().filter(|_| user.email_verified)?;
    Some(email.to_ascii_lowercase())
}

/// The `org` claim: which organization a token is for and what its holder may
/// do there.
pub fn claim(app: &App, membership: &Membership) -> Value {
    let rules = &app.settings.organizations;
    let mut claim = json!({
        "id": membership.id,
        "slug": membership.slug,
        "role": membership.role,
        "permissions": rules.permissions_of(&membership.role),
    });
    if rules.teams {
        claim["teams"] = json!(membership.teams);
    }
    claim
}

/// Where a session is working, if they're still in it.
pub async fn active(
    db: &PgPool,
    app: &App,
    user_id: &str,
    organization: Option<&str>,
) -> sqlx::Result<Option<Membership>> {
    match organization.filter(|_| app.settings.organizations.enabled) {
        Some(id) => membership(db, &app.id, user_id, id).await,
        None => Ok(None),
    }
}

// ---------------------------------------------------------------- changing

/// What someone typed for a new organization, or a changed one.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Details {
    pub name: Option<String>,
    pub slug: Option<String>,
    /// Empty takes the picture away.
    pub image_url: Option<String>,
    pub public_metadata: Option<Value>,
    pub private_metadata: Option<Value>,
}

/// Names go in emails, so nothing that would turn into a link.
pub fn tidy_name(name: &str) -> ApiResult<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = name.to_ascii_lowercase();
    let linky = lower.contains("://") || lower.contains("www.");
    if name.is_empty() || name.chars().count() > 64 || linky || name.chars().any(char::is_control) {
        return Err(bad(
            "invalid_name",
            "Give it a name up to 64 characters, without a web address.",
        ));
    }
    Ok(name)
}

pub fn slug_ok(slug: &str) -> bool {
    (2..=48).contains(&slug.len())
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
}

pub fn slug_from(name: &str) -> String {
    let mut slug = String::new();
    for c in name.to_ascii_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.truncate(38);
    let slug = slug.trim_matches('-');
    if slug_ok(slug) {
        slug.into()
    } else {
        "team".into()
    }
}

fn picture(typed: Option<String>) -> ApiResult<Option<String>> {
    let url = typed
        .map(|url| url.trim().to_string())
        .filter(|u| !u.is_empty());
    if url
        .as_ref()
        .is_some_and(|u| !u.starts_with("https://") || u.len() > 2048)
    {
        return Err(bad(
            "invalid_image",
            "Use an https:// address for the picture.",
        ));
    }
    Ok(url)
}

fn taken(error: sqlx::Error) -> ApiError {
    match error.as_database_error() {
        Some(db) if db.is_unique_violation() => bad("slug_taken", "That short name is taken."),
        _ => error.into(),
    }
}

/// Make one. Whoever makes it for themselves is its admin.
pub async fn create(
    db: &PgPool,
    app: &App,
    details: Details,
    creator: Option<&str>,
) -> ApiResult<Organization> {
    let name = tidy_name(details.name.as_deref().unwrap_or_default())?;
    let image = picture(details.image_url)?;
    let public = metadata(details.public_metadata)?.unwrap_or_else(|| json!({}));
    let private = metadata(details.private_metadata)?.unwrap_or_else(|| json!({}));
    let chosen = details.slug.filter(|slug| !slug.trim().is_empty());
    let id = crypto::new_id("org");
    let mut tx = db.begin().await?;
    let slug = match chosen {
        Some(slug) => check_slug(&slug)?,
        None => {
            // The name's own, or that and a few letters when it's in use.
            let base = slug_from(&name);
            let used: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM organizations WHERE app_id = $1 AND slug = $2)",
            )
            .bind(&app.id)
            .bind(&base)
            .fetch_one(&mut *tx)
            .await?;
            if used {
                format!("{base}-{}", &id[id.len() - 6..])
            } else {
                base
            }
        }
    };
    sqlx::query(
        "INSERT INTO organizations (id, app_id, slug, name, image_url, public_metadata, private_metadata, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(&id)
    .bind(&app.id)
    .bind(slug)
    .bind(name)
    .bind(image)
    .bind(public)
    .bind(private)
    .bind(creator)
    .execute(&mut *tx)
    .await
    .map_err(taken)?;
    if let Some(user_id) = creator {
        put_member(&mut tx, app, &id, user_id, ADMIN).await?;
    }
    tx.commit().await?;
    find(db, &app.id, &id).await
}

/// How many more this person may make.
pub async fn can_make(db: &PgPool, app: &App, user_id: &str) -> ApiResult<bool> {
    if !app.settings.organizations.people_can_create {
        return Ok(false);
    }
    let made: i64 = sqlx::query_scalar("SELECT count(*) FROM organizations WHERE created_by = $1")
        .bind(user_id)
        .fetch_one(db)
        .await?;
    Ok(made < MOST_MADE)
}

fn check_slug(typed: &str) -> ApiResult<String> {
    let slug = typed.trim().to_ascii_lowercase();
    if slug_ok(&slug) {
        return Ok(slug);
    }
    Err(bad(
        "invalid_slug",
        "Use 2 to 48 lowercase letters, numbers and dashes for the short name.",
    ))
}

fn metadata(value: Option<Value>) -> ApiResult<Option<Value>> {
    crate::routes::server::metadata(value)
}

/// Whatever isn't given stays as it is.
pub async fn update(db: &PgPool, app_id: &str, id: &str, new: Details) -> ApiResult<Organization> {
    let old = find(db, app_id, id).await?;
    let name = match new.name {
        Some(name) => tidy_name(&name)?,
        None => old.name,
    };
    let slug = match new.slug {
        Some(slug) if slug != old.slug => check_slug(&slug)?,
        _ => old.slug,
    };
    let image = match new.image_url {
        Some(url) => picture(Some(url))?,
        None => old.image_url,
    };
    sqlx::query(
        "UPDATE organizations SET name = $3, slug = $4, image_url = $5, \
         public_metadata = coalesce($6, public_metadata), private_metadata = coalesce($7, private_metadata), \
         updated_at = now() WHERE app_id = $1 AND id = $2",
    )
    .bind(app_id)
    .bind(&old.id)
    .bind(name)
    .bind(slug)
    .bind(image)
    .bind(metadata(new.public_metadata)?)
    .bind(metadata(new.private_metadata)?)
    .execute(db)
    .await
    .map_err(taken)?;
    find(db, app_id, &old.id).await
}

pub async fn delete(db: &PgPool, app_id: &str, id: &str) -> ApiResult<()> {
    let gone = sqlx::query("DELETE FROM organizations WHERE app_id = $1 AND id = $2")
        .bind(app_id)
        .bind(id)
        .execute(db)
        .await?;
    if gone.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(())
}

async fn put_member(
    tx: &mut Transaction<'_, Postgres>,
    app: &App,
    organization: &str,
    user_id: &str,
    role: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO organization_members (organization_id, user_id, app_id, role) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (organization_id, user_id) DO NOTHING",
    )
    .bind(organization)
    .bind(user_id)
    .bind(&app.id)
    .bind(role)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Put someone in, from the app's own server or the dashboard.
pub async fn add_member(
    db: &PgPool,
    app: &App,
    organization: &str,
    user_id: &str,
    role: &str,
) -> ApiResult<()> {
    app.settings.organizations.role_ok(role)?;
    let user = users::by_id(db, &app.id, user_id).await?;
    let user = user
        .filter(|user| !user.guest)
        .ok_or_else(|| bad("unknown_user", "There's no user with that id."))?;
    if membership(db, &app.id, &user.id, organization)
        .await?
        .is_some()
    {
        return Err(bad("already_member", "They're already in it."));
    }
    let mut tx = db.begin().await?;
    put_member(&mut tx, app, organization, &user.id, role).await?;
    if let Some(email) = &user.email {
        drop_invitation(&mut tx, organization, email).await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn drop_invitation(
    tx: &mut Transaction<'_, Postgres>,
    organization: &str,
    email: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "DELETE FROM organization_invitations WHERE organization_id = $1 AND email = lower($2)",
    )
    .bind(organization)
    .bind(email)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Who is changing a member.
#[derive(Clone, Copy)]
pub enum By<'a> {
    /// The app's server, or the dashboard: anything goes.
    App,
    /// Someone in the organization.
    Member(&'a str),
}

/// Change someone's role, or with None take them out. Checked with the
/// organization's row locked, so two admins can't each remove the other.
pub async fn change_member(
    db: &PgPool,
    app: &App,
    organization: &str,
    user_id: &str,
    role: Option<&str>,
    by: By<'_>,
) -> ApiResult<()> {
    let rules = &app.settings.organizations;
    if let Some(role) = role {
        rules.role_ok(role)?;
    }
    let mut tx = db.begin().await?;
    sqlx::query("SELECT 1 FROM organizations WHERE app_id = $1 AND id = $2 FOR UPDATE")
        .bind(&app.id)
        .bind(organization)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    let roles: Vec<(String, String)> = sqlx::query_as(
        "SELECT user_id, role FROM organization_members WHERE organization_id = $1 \
         AND (role = 'admin' OR user_id = $2 OR user_id = $3)",
    )
    .bind(organization)
    .bind(user_id)
    .bind(match by {
        By::Member(id) => id,
        By::App => "",
    })
    .fetch_all(&mut *tx)
    .await?;
    let role_of = |id: &str| {
        roles
            .iter()
            .find(|(who, _)| who == id)
            .map(|(_, r)| r.as_str())
    };
    let old = role_of(user_id).ok_or(ApiError::NotFound)?;
    if let By::Member(actor) = by {
        let own = role_of(actor).ok_or(ApiError::NotFound)?;
        let leaving = actor == user_id && role.is_none();
        let may = rules
            .permissions_of(own)
            .iter()
            .any(|p| p == MANAGE_MEMBERS)
            && rules.covers(own, old)
            && role.is_none_or(|role| rules.covers(own, role));
        if !leaving && !may {
            return Err(not_allowed());
        }
        let admins = roles.iter().filter(|(_, role)| role == ADMIN).count();
        if old == ADMIN && role != Some(ADMIN) && admins == 1 {
            return Err(bad(
                "last_admin",
                "An organization needs an admin. Make someone else one first.",
            ));
        }
    }
    let query = match role {
        Some(_) => {
            "UPDATE organization_members SET role = $3 WHERE organization_id = $1 AND user_id = $2 AND role <> $3"
        }
        None => {
            "DELETE FROM organization_members WHERE organization_id = $1 AND user_id = $2 AND $3::text IS NULL"
        }
    };
    sqlx::query(query)
        .bind(organization)
        .bind(user_id)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub fn not_allowed() -> ApiError {
    bad("not_allowed", "Your role doesn't allow that.")
}

/// Work in another organization, or with None in none of them.
pub async fn switch(
    db: &PgPool,
    app: &App,
    session_id: &str,
    user_id: &str,
    organization: Option<&str>,
) -> ApiResult<()> {
    if let Some(id) = organization {
        membership(db, &app.id, user_id, id)
            .await?
            .ok_or(ApiError::NotFound)?;
    }
    sqlx::query(
        "WITH here AS (UPDATE sessions SET organization_id = $3 WHERE app_id = $1 AND id = $2 RETURNING actor) \
         UPDATE users SET last_organization_id = $3 WHERE app_id = $1 AND id = $4 \
         AND EXISTS (SELECT 1 FROM here WHERE actor IS NULL)",
    )
    .bind(&app.id)
    .bind(session_id)
    .bind(organization)
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(())
}

// ---------------------------------------------------------------- inviting

/// Invite addresses. Ones that can't be come back with the reason; the rest
/// still go out.
pub async fn invite(
    state: &State,
    app: &App,
    organization: &Organization,
    emails: Vec<String>,
    role: &str,
    by: By<'_>,
) -> ApiResult<(Vec<String>, Vec<Skipped>)> {
    let (db, rules) = (&state.db, &app.settings.organizations);
    rules.role_ok(role)?;
    if emails.is_empty() || emails.len() > BATCH {
        let message = format!("Invite from 1 to {BATCH} people at a time.");
        return Err(ApiError::BadRequest("invalid_emails", message));
    }
    // The link opens the app's own page, never one of ours.
    if app.settings.pages.sign_in(&[]).is_none() {
        return Err(bad(
            "no_sign_in_page",
            "This app hasn't said where its sign-in page is, so an invitation would lead nowhere.",
        ));
    }
    let mut invited_by = None;
    if let By::Member(actor) = by {
        let own = membership(db, &app.id, actor, &organization.id).await?;
        let own = own.ok_or(ApiError::NotFound)?.role;
        let may = rules
            .permissions_of(&own)
            .iter()
            .any(|p| p == MANAGE_MEMBERS);
        if !may || !rules.covers(&own, role) {
            return Err(not_allowed());
        }
        let day = std::time::Duration::from_secs(24 * 3600);
        for _ in &emails {
            if !state
                .limiter
                .allow(&format!("org-invite:{actor}"), 100, day)
            {
                return Err(ApiError::TooManyRequests);
            }
        }
        invited_by = Some(actor);
    }
    let left = invitations::DAILY_LIMIT - invitations::sent_today(db, &app.id).await?;
    if emails.len() as i64 > left {
        return Err(bad(
            "too_many_invitations",
            "Too many invitations today. Try again tomorrow.",
        ));
    }
    let (mut invited, mut skipped) = (Vec::new(), Vec::new());
    for typed in emails {
        let mut skip = |email: String, reason| skipped.push(Skipped { email, reason });
        let Some(address) = users::normalize_email(&typed) else {
            skip(typed, "Not an email address");
            continue;
        };
        if restrictions::blocked(&app.settings, &address).is_some() {
            skip(address, "Blocked from signing up");
            continue;
        }
        let user = users::by_email(db, &app.id, &address).await?;
        if let Some(user) = &user
            && membership(db, &app.id, &user.id, &organization.id)
                .await?
                .is_some()
        {
            skip(address, "Already in it");
            continue;
        }
        let token = format!("oi_{}", crypto::random_token(32));
        let made: Option<(String,)> = sqlx::query_as(&format!(
            "INSERT INTO organization_invitations \
               (id, app_id, organization_id, email, role, token_hash, invited_by, expires_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '{INVITATION_DAYS} days') \
             ON CONFLICT (organization_id, email) DO UPDATE SET role = EXCLUDED.role, \
               token_hash = EXCLUDED.token_hash, invited_by = EXCLUDED.invited_by, sent_at = now(), \
               expires_at = EXCLUDED.expires_at \
             WHERE organization_invitations.sent_at < now() - interval '1 minute' RETURNING id"
        ))
        .bind(crypto::new_id("oinv"))
        .bind(&app.id)
        .bind(&organization.id)
        .bind(&address)
        .bind(role)
        .bind(crypto::sha256(token.as_bytes()))
        .bind(invited_by)
        .fetch_optional(db)
        .await?;
        if made.is_none() {
            skip(address, "Invited a moment ago");
            continue;
        }
        let pages = &app.settings.pages;
        let to = [("invite", token.as_str())];
        let url = if user.is_some() {
            pages.sign_in(&to)
        } else {
            pages.sign_up(&to)
        };
        let link = email::Link {
            url: url.unwrap_or_default(),
            color: app.brand_color().into(),
            ink: app.brand_ink().into(),
        };
        let message = email::organization_invitation(app.display_name(), &organization.name, link);
        match email::send(state, app, &address, &message).await {
            Ok(_) => invited.push(address),
            Err(error) => {
                tracing::error!(?error, "send organization invitation");
                skip(address, "The email couldn't be sent");
            }
        }
    }
    Ok((invited, skipped))
}

pub async fn uninvite(db: &PgPool, organization: &str, id: &str) -> ApiResult<String> {
    let email = sqlx::query_scalar(
        "DELETE FROM organization_invitations WHERE organization_id = $1 AND id = $2 RETURNING email",
    )
    .bind(organization)
    .bind(id)
    .fetch_optional(db)
    .await?;
    email.ok_or(ApiError::NotFound)
}

/// Who an invitation link was for, and to what.
pub async fn invited(
    db: &PgPool,
    app_id: &str,
    token: &str,
) -> sqlx::Result<Option<(String, String)>> {
    sqlx::query_as(
        "SELECT i.email, o.name FROM organization_invitations i JOIN organizations o ON o.id = i.organization_id \
         WHERE i.app_id = $1 AND i.token_hash = $2 AND i.expires_at > now()",
    )
    .bind(app_id)
    .bind(crypto::sha256(token.as_bytes()))
    .fetch_optional(db)
    .await
}

/// Which invitation someone is answering.
pub enum Which<'a> {
    Id(&'a str),
    /// From the link in the email.
    Token(&'a str),
}

/// Join, or turn it down. Only with the invited address, proved theirs: a
/// forwarded link lets nobody else in.
pub async fn answer(
    db: &PgPool,
    app: &App,
    user: &User,
    which: Which<'_>,
    join: bool,
) -> ApiResult<String> {
    let gone = || {
        bad(
            "invitation_gone",
            "That invitation has expired, was already used, or is for another email address.",
        )
    };
    // The token only ever went to that inbox, so it proves the address too.
    let (id, token, email) = match which {
        Which::Id(id) => (Some(id), None, proved_email(user)),
        Which::Token(token) => {
            let hash = crypto::sha256(token.as_bytes());
            (
                None,
                Some(hash),
                user.email.as_deref().map(str::to_lowercase),
            )
        }
    };
    let email = email.ok_or_else(gone)?;
    let mut tx = db.begin().await?;
    let found: Option<(String, String)> = sqlx::query_as(
        "DELETE FROM organization_invitations WHERE app_id = $1 AND email = $2 \
         AND (id = $3 OR token_hash = $4) AND expires_at > now() RETURNING organization_id, role",
    )
    .bind(&app.id)
    .bind(email)
    .bind(id)
    .bind(token)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((organization, role)) = found else {
        tx.rollback().await?;
        let Which::Token(token) = which else {
            return Err(gone());
        };
        // Still waiting, so it can only be the address.
        return Err(match invited(db, &app.id, token).await? {
            Some(_) => bad(
                "invitation_not_yours",
                "That invitation is for another email address.",
            ),
            None => gone(),
        });
    };
    if join {
        put_member(&mut tx, app, &organization, &user.id, &role).await?;
    }
    tx.commit().await?;
    Ok(organization)
}

/// Whether an organization has asked for this address.
pub async fn is_invited(db: &PgPool, app: &App, email: &str) -> sqlx::Result<bool> {
    if !app.settings.organizations.enabled {
        return Ok(false);
    }
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM organization_invitations \
         WHERE app_id = $1 AND email = lower($2) AND expires_at > now())",
    )
    .bind(&app.id)
    .bind(email)
    .fetch_one(db)
    .await
}

/// Before someone deletes their account: organizations others are in must keep
/// an admin. Returns the name of one that wouldn't.
pub async fn needs_them(db: &PgPool, user_id: &str) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "SELECT o.name FROM organization_members m JOIN organizations o ON o.id = m.organization_id \
         WHERE m.user_id = $1 AND m.role = 'admin' \
         AND EXISTS (SELECT 1 FROM organization_members x WHERE x.organization_id = o.id AND x.user_id <> $1) \
         AND NOT EXISTS (SELECT 1 FROM organization_members x WHERE x.organization_id = o.id \
             AND x.user_id <> $1 AND x.role = 'admin') LIMIT 1",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await
}

/// The ones nobody but this person is in, which go when they do.
pub async fn delete_solo(db: &PgPool, user_id: &str) -> sqlx::Result<()> {
    sqlx::query(
        "DELETE FROM organizations o USING organization_members m WHERE m.organization_id = o.id AND m.user_id = $1 \
         AND NOT EXISTS (SELECT 1 FROM organization_members x WHERE x.organization_id = o.id AND x.user_id <> $1)",
    )
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> Settings {
        let role = |key: &str, permissions: &[&str]| Role {
            key: key.into(),
            name: key.into(),
            permissions: permissions.iter().map(|p| (*p).into()).collect(),
        };
        let mut rules = Settings {
            enabled: true,
            permissions: vec!["invoices:write".into(), "invoices:read".into()],
            roles: vec![
                role("lead", &[MANAGE_MEMBERS, "invoices:read"]),
                role("finance", &["invoices:read", "invoices:write", "made:up"]),
            ],
            ..Default::default()
        };
        rules.check(&Map::new()).unwrap();
        rules
    }

    #[test]
    fn nobody_hands_out_more_than_they_have() {
        let rules = rules();
        assert!(rules.covers(ADMIN, ADMIN) && rules.covers(ADMIN, "finance"));
        assert!(rules.covers("lead", MEMBER) && rules.covers("lead", "lead"));
        assert!(!rules.covers("lead", ADMIN) && !rules.covers("lead", "finance"));
    }

    #[test]
    fn roles_and_permissions_are_tidied() {
        let rules = rules();
        assert_eq!(
            rules.permissions_of("finance"),
            ["invoices:read", "invoices:write"],
            "only ones the app has"
        );
        assert_eq!(rules.permissions_of(ADMIN).len(), 4);
        assert!(rules.permissions_of("since-removed").is_empty());
        let refused = |edit: fn(&mut Settings)| {
            let mut rules = rules.clone();
            edit(&mut rules);
            rules.check(&Map::new()).is_err()
        };
        assert!(refused(|r| r.roles[0].key = ADMIN.into()));
        assert!(refused(|r| r.roles[0].key = "finance".into()));
        assert!(refused(|r| r.permissions.push("Has Spaces".into())));
        let own = json!({ "org": "mine" });
        assert!(rules.clone().check(own.as_object().unwrap()).is_err());
    }

    #[test]
    fn slugs_come_from_names() {
        assert_eq!(slug_from("Acme & Sons, Inc."), "acme-sons-inc");
        assert_eq!(slug_from("東京"), "team");
        assert!(tidy_name("see https://evil.example").is_err());
        assert_eq!(tidy_name("  Acme   Inc ").unwrap(), "Acme Inc");
    }
}
