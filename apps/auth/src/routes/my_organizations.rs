//! The organizations of the person signed in, for `<OrganizationSwitcher />`
//! and `<OrganizationProfile />` inside the app. Their role in each decides
//! what they can do.

use axum::extract::{Path, Query};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::me::Me;
use super::organizations::Invite;
use crate::error::{ApiError, ApiResult};
use crate::organizations::{
    self, ADMIN, By, Details, MANAGE, MANAGE_MEMBERS, Membership, Organization, Which,
};
use crate::{State, audit, email_domains, teams};

pub fn router() -> Router<State> {
    const ONE: &str = "/v1/me/organizations/{org}";
    Router::new()
        .route("/v1/me/organizations", get(mine).post(create))
        .route("/v1/me/organizations/switch", post(switch))
        .route("/v1/me/organizations/answer", post(answer))
        .route(ONE, get(one).post(update))
        .route(&format!("{ONE}/delete"), post(remove))
        .route(&format!("{ONE}/leave"), post(leave))
        .route(&format!("{ONE}/invitations"), post(invite))
        .route(
            &format!("{ONE}/invitations/{{invitation}}/remove"),
            post(uninvite),
        )
        .route(&format!("{ONE}/members/{{user}}/role"), post(set_role))
        .route(&format!("{ONE}/members/{{user}}/remove"), post(take_out))
}

type Answer = ApiResult<Json<Value>>;

fn done() -> Answer {
    Ok(Json(json!({ "ok": true })))
}

impl Me {
    /// Their place in an organization, or nothing: one they're not in looks
    /// the same as one that doesn't exist.
    pub(super) async fn place(&self, id: &str) -> ApiResult<Membership> {
        organizations::on(&self.app)?;
        organizations::membership(&self.state.db, &self.app.id, &self.user.id, id)
            .await?
            .ok_or(ApiError::NotFound)
    }

    fn may(&self, place: &Membership, permission: &str) -> bool {
        let rules = &self.app.settings.organizations;
        rules
            .permissions_of(&place.role)
            .iter()
            .any(|has| has == permission)
    }

    pub(super) async fn place_with(&self, id: &str, permission: &str) -> ApiResult<Membership> {
        let place = self.place(id).await?;
        if self.may(&place, permission) {
            return Ok(place);
        }
        Err(organizations::not_allowed())
    }

    async fn whole(&self, id: &str) -> ApiResult<Organization> {
        organizations::find(&self.state.db, &self.app.id, id).await
    }

    pub(super) async fn log(&self, action: &str, id: &str, name: &str, mut data: Value) {
        data["organization_id"] = json!(id);
        data["name"] = json!(name);
        let (db, who) = (&self.state.db, Some(self.user.id.as_str()));
        audit::log(db, &self.app.id, who, action, &self.client, data).await;
    }
}

fn shown(me: &Me, place: &Membership) -> Value {
    json!({
        "id": place.id,
        "slug": place.slug,
        "name": place.name,
        "image_url": place.image_url,
        "public_metadata": place.public_metadata,
        "role": place.role,
        "teams": place.teams,
        "permissions": me.app.settings.organizations.permissions_of(&place.role),
    })
}

async fn mine(me: Me) -> Answer {
    let (db, app) = (&me.state.db, &me.app);
    if !app.settings.organizations.enabled {
        return Ok(Json(json!({ "enabled": false, "data": [] })));
    }
    let list = organizations::of(db, &app.id, &me.user.id).await?;
    let active = me.session.organization_id.as_deref();
    let active = active.filter(|id| list.iter().any(|place| place.id == *id));
    let list: Vec<Value> = list.iter().map(|place| shown(&me, place)).collect();
    Ok(Json(json!({
        "enabled": true,
        "active": active,
        "data": list,
        "invitations": organizations::waiting_for(db, &app.id, &me.user).await?,
        "suggestions": email_domains::suggestions(db, app, &me.user.id).await?,
        "can_create": organizations::can_make(db, app, &me.user.id).await?,
    })))
}

/// Make one, and start working in it. Private metadata is the server's alone.
async fn create(me: Me, Json(body): Json<Named>) -> Answer {
    organizations::on(&me.app)?;
    let db = &me.state.db;
    if !organizations::can_make(db, &me.app, &me.user.id).await? {
        return Err(organizations::bad(
            "cannot_create",
            "You can't create an organization here.",
        ));
    }
    let made = organizations::create(db, &me.app, body.into(), Some(&me.user.id)).await?;
    let (session, user) = (&me.session.id, &me.user.id);
    organizations::switch(db, &me.app, session, user, Some(&made.id)).await?;
    me.log("organization.created", &made.id, &made.name, json!({}))
        .await;
    let place = me.place(&made.id).await?;
    Ok(Json(shown(&me, &place)))
}

/// What someone in it can say about an organization.
#[derive(Deserialize)]
struct Named {
    name: Option<String>,
    slug: Option<String>,
    image_url: Option<String>,
}

impl From<Named> for Details {
    fn from(named: Named) -> Self {
        Self {
            name: named.name,
            slug: named.slug,
            image_url: named.image_url,
            ..Default::default()
        }
    }
}

#[derive(Deserialize)]
struct Switch {
    /// Null works in none of them.
    organization_id: Option<String>,
}

async fn switch(me: Me, Json(body): Json<Switch>) -> Answer {
    organizations::on(&me.app)?;
    let to = body.organization_id.as_deref();
    let (db, session) = (&me.state.db, &me.session.id);
    organizations::switch(db, &me.app, session, &me.user.id, to).await?;
    done()
}

#[derive(Deserialize)]
struct AnswerBody {
    invitation_id: Option<String>,
    /// From the link in the email, in place of the id.
    token: Option<String>,
    accept: bool,
}

/// Join an organization that invited them, and start working in it.
async fn answer(me: Me, Json(body): Json<AnswerBody>) -> Answer {
    organizations::on(&me.app)?;
    let which = match (&body.token, &body.invitation_id) {
        (Some(token), _) => Which::Token(token),
        (None, Some(id)) => Which::Id(id),
        (None, None) => return Err(ApiError::NotFound),
    };
    let db = &me.state.db;
    let id = organizations::answer(db, &me.app, &me.user, which, body.accept).await?;
    if !body.accept {
        return done();
    }
    let (session, user) = (&me.session.id, &me.user.id);
    organizations::switch(db, &me.app, session, user, Some(&id)).await?;
    let place = me.place(&id).await?;
    let data = json!({ "role": place.role });
    me.log("organization.joined", &id, &place.name, data).await;
    Ok(Json(shown(&me, &place)))
}

#[derive(Deserialize)]
struct Page {
    query: Option<String>,
    offset: Option<i64>,
}

async fn one(me: Me, Path(id): Path<String>, Query(page): Query<Page>) -> Answer {
    let place = me.place(&id).await?;
    let db = &me.state.db;
    let offset = page.offset.unwrap_or(0).max(0);
    let query = page.query.as_deref();
    let (members, total) = organizations::members(db, &id, query, 50, offset).await?;
    let manages = me.may(&place, MANAGE_MEMBERS);
    let invitations = match manages {
        true => organizations::invitations(db, &id).await?,
        false => Vec::new(),
    };
    let mut body = shown(&me, &place);
    body["members"] = json!(members);
    body["total_members"] = json!(total);
    body["invitations"] = json!(invitations);
    body["roles"] = json!(me.app.settings.organizations.all_roles());
    body["can"] = json!({
        "manage": me.may(&place, MANAGE),
        "manage_domains": me.app.settings.organizations.email_domains && me.may(&place, MANAGE),
        "manage_teams": me.app.settings.organizations.teams && manages,
        "manage_members": manages,
        "delete": place.role == ADMIN,
    });
    if me.app.settings.organizations.teams {
        body["teams"] = json!(teams::list(db, &id).await?);
    }
    if me.app.settings.organizations.email_domains && me.may(&place, MANAGE) {
        body["domains"] = json!(email_domains::list(db, &id).await?);
    }
    Ok(Json(body))
}

async fn update(me: Me, Path(id): Path<String>, Json(body): Json<Named>) -> Answer {
    me.place_with(&id, MANAGE).await?;
    let new = organizations::update(&me.state.db, &me.app.id, &id, body.into()).await?;
    me.log("organization.updated", &id, &new.name, json!({}))
        .await;
    done()
}

#[derive(Deserialize)]
struct Confirm {
    /// Its name, typed out.
    confirm: String,
}

async fn remove(me: Me, Path(id): Path<String>, Json(body): Json<Confirm>) -> Answer {
    let place = me.place(&id).await?;
    if place.role != ADMIN {
        return Err(organizations::not_allowed());
    }
    if body.confirm.trim() != place.name {
        return Err(organizations::bad(
            "not_confirmed",
            "Type the organization's name to confirm.",
        ));
    }
    organizations::delete(&me.state.db, &me.app.id, &id).await?;
    me.log("organization.deleted", &id, &place.name, json!({}))
        .await;
    done()
}

async fn leave(me: Me, Path(id): Path<String>) -> Answer {
    let user = me.user.id.clone();
    change(&me, &id, &user, None).await
}

#[derive(Deserialize)]
struct RoleBody {
    role: String,
}

async fn set_role(
    me: Me,
    Path((id, user)): Path<(String, String)>,
    Json(body): Json<RoleBody>,
) -> Answer {
    change(&me, &id, &user, Some(&body.role)).await
}

async fn take_out(me: Me, Path((id, user)): Path<(String, String)>) -> Answer {
    change(&me, &id, &user, None).await
}

async fn change(me: &Me, id: &str, user: &str, role: Option<&str>) -> Answer {
    let place = me.place(id).await?;
    let (db, by) = (&me.state.db, By::Member(&me.user.id));
    organizations::change_member(db, &me.app, id, user, role, by).await?;
    let action = match role {
        Some(_) => "organization.role_changed",
        None if user == me.user.id => "organization.left",
        None => "organization.member_removed",
    };
    let data = json!({ "user_id": user, "role": role });
    me.log(action, id, &place.name, data).await;
    done()
}

async fn invite(me: Me, Path(id): Path<String>, Json(body): Json<Invite>) -> Answer {
    me.place_with(&id, MANAGE_MEMBERS).await?;
    let to = me.whole(&id).await?;
    let by = By::Member(&me.user.id);
    let (invited, skipped) =
        organizations::invite(&me.state, &me.app, &to, body.emails, &body.role, by).await?;
    for email in &invited {
        me.log(
            "organization.invited",
            &id,
            &to.name,
            json!({ "email": email }),
        )
        .await;
    }
    Ok(Json(json!({ "invited": invited, "skipped": skipped })))
}

async fn uninvite(me: Me, Path((id, invitation)): Path<(String, String)>) -> Answer {
    let place = me.place_with(&id, MANAGE_MEMBERS).await?;
    let email = organizations::uninvite(&me.state.db, &id, &invitation).await?;
    let data = json!({ "email": email });
    me.log("organization.uninvited", &id, &place.name, data)
        .await;
    done()
}
