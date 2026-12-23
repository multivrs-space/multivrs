//! Groups inside an organization, such as design or support. A person's teams
//! go in their token beside their role.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};

use crate::apps::App;
use crate::crypto;
use crate::error::{ApiError, ApiResult};
use crate::organizations::{bad, slug_from, slug_ok, tidy_name};

const MOST: i64 = 100;
/// Teams travel in every token, which has to fit in a cookie.
pub const MOST_EACH: i64 = 20;

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct Team {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub members: i64,
    pub created_at: DateTime<Utc>,
}

const TEAM: &str = "SELECT t.id, t.slug, t.name, t.created_at, \
    (SELECT count(*) FROM organization_team_members m WHERE m.team_id = t.id) AS members \
    FROM organization_teams t WHERE t.organization_id = $1";

pub fn on(app: &App) -> ApiResult<()> {
    if app.settings.organizations.teams {
        return Ok(());
    }
    Err(bad("teams_off", "Teams are off for this app."))
}

pub async fn list(db: &PgPool, organization: &str) -> sqlx::Result<Vec<Team>> {
    sqlx::query_as(&format!("{TEAM} ORDER BY lower(t.name), t.id"))
        .bind(organization)
        .fetch_all(db)
        .await
}

/// By its id or its short name.
pub async fn find(db: &PgPool, organization: &str, id: &str) -> ApiResult<Team> {
    sqlx::query_as(&format!("{TEAM} AND (t.id = $2 OR t.slug = $2)"))
        .bind(organization)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::NotFound)
}

#[derive(Deserialize)]
pub struct New {
    name: String,
    /// What tokens call it. Made from the name when left out, and never
    /// changed afterwards: apps check for it.
    slug: Option<String>,
}

pub async fn create(db: &PgPool, organization: &str, new: New) -> ApiResult<Team> {
    let name = tidy_name(&new.name)?;
    let slug = match new.slug.filter(|slug| !slug.trim().is_empty()) {
        Some(slug) => slug.trim().to_ascii_lowercase(),
        None => slug_from(&name),
    };
    if !slug_ok(&slug) || slug.len() > 30 {
        return Err(bad(
            "invalid_slug",
            "Use 2 to 30 lowercase letters, numbers and dashes for the team's short name.",
        ));
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM organization_teams WHERE organization_id = $1")
            .bind(organization)
            .fetch_one(db)
            .await?;
    if count >= MOST {
        return Err(bad(
            "too_many_teams",
            "An organization can have up to 100 teams.",
        ));
    }
    let id = crypto::new_id("team");
    let made = sqlx::query(
        "INSERT INTO organization_teams (id, organization_id, slug, name) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (organization_id, slug) DO NOTHING",
    )
    .bind(&id)
    .bind(organization)
    .bind(slug)
    .bind(name)
    .execute(db)
    .await?;
    if made.rows_affected() == 0 {
        return Err(bad("slug_taken", "There's already a team with that name."));
    }
    find(db, organization, &id).await
}

pub async fn rename(db: &PgPool, organization: &str, id: &str, name: &str) -> ApiResult<Team> {
    let team = find(db, organization, id).await?;
    sqlx::query("UPDATE organization_teams SET name = $2 WHERE id = $1")
        .bind(&team.id)
        .bind(tidy_name(name)?)
        .execute(db)
        .await?;
    find(db, organization, &team.id).await
}

pub async fn delete(db: &PgPool, organization: &str, id: &str) -> ApiResult<Team> {
    let team = find(db, organization, id).await?;
    sqlx::query("DELETE FROM organization_teams WHERE id = $1")
        .bind(&team.id)
        .execute(db)
        .await?;
    Ok(team)
}

/// Put someone in a team, or take them out. They must be in the organization.
pub async fn set_member(
    db: &PgPool,
    organization: &str,
    id: &str,
    user_id: &str,
    inside: bool,
) -> ApiResult<Team> {
    let team = find(db, organization, id).await?;
    if !inside {
        sqlx::query("DELETE FROM organization_team_members WHERE team_id = $1 AND user_id = $2")
            .bind(&team.id)
            .bind(user_id)
            .execute(db)
            .await?;
        return Ok(team);
    }
    let mut tx = db.begin().await?;
    // Their place is locked, so two at once can't both pass the count.
    sqlx::query(
        "SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2 FOR UPDATE",
    )
    .bind(organization)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| bad("not_a_member", "They're not in this organization."))?;
    let already: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM organization_team_members \
         WHERE organization_id = $1 AND user_id = $2 AND team_id <> $3",
    )
    .bind(organization)
    .bind(user_id)
    .bind(&team.id)
    .fetch_one(&mut *tx)
    .await?;
    if already >= MOST_EACH {
        return Err(bad("too_many_teams", "Someone can be in up to 20 teams."));
    }
    sqlx::query(
        "INSERT INTO organization_team_members (organization_id, team_id, user_id) VALUES ($1, $2, $3) \
         ON CONFLICT DO NOTHING",
    )
    .bind(organization)
    .bind(&team.id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(team)
}
