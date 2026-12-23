//! An app's organizations, for its servers (`/v1/organizations`, with the
//! secret key) and for the dashboard (`/admin/apps/{app}/organizations`).
//! Both can do the same things.

use std::collections::HashMap;

use axum::extract::{FromRequestParts, Path, Query};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::routing::{delete, get, patch};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::admin::{Admin, load};
use super::server::SecretKeyApp;
use crate::apps::App;
use crate::error::{ApiError, ApiResult};
use crate::organizations::{self, By, Details, MEMBER, Organization};
use crate::{Client, State, audit};

/// The app's server, then the dashboard.
pub(super) const BASES: [&str; 2] = ["/v1/organizations", "/admin/apps/{app}/organizations"];

pub fn router() -> Router<State> {
    let mut all = Router::new();
    for base in BASES {
        all = all
            .route(base, get(list).post(create))
            .route(
                &format!("{base}/{{org}}"),
                get(one).patch(update).delete(remove),
            )
            .route(&format!("{base}/{{org}}/members"), get(members).post(add))
            .route(
                &format!("{base}/{{org}}/members/{{user}}"),
                patch(set_role).delete(take_out),
            )
            .route(
                &format!("{base}/{{org}}/invitations"),
                get(invitations).post(invite),
            )
            .route(
                &format!("{base}/{{org}}/invitations/{{invitation}}"),
                delete(uninvite),
            );
    }
    all.route("/v1/users/{user}/organizations", get(of_user))
}

/// Whoever holds the app's secret key, or the dashboard.
pub(super) struct Operator {
    pub state: State,
    pub app: App,
    client: Client,
    admin: Option<Admin>,
    path: HashMap<String, String>,
}

impl FromRequestParts<State> for Operator {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, ApiError> {
        let Path(path) = Path::<HashMap<String, String>>::from_request_parts(parts, state)
            .await
            .map_err(|_| ApiError::NotFound)?;
        let Ok(client) = Client::from_request_parts(parts, state).await;
        let (app, admin) = match path.get("app") {
            Some(id) => {
                let admin = Admin::from_request_parts(parts, state).await?;
                (load(state, id).await?, Some(admin))
            }
            None => {
                let SecretKeyApp(app) = SecretKeyApp::from_request_parts(parts, state).await?;
                (app, None)
            }
        };
        organizations::on(&app)?;
        Ok(Self {
            state: state.clone(),
            app,
            client,
            admin,
            path,
        })
    }
}

impl Operator {
    pub fn part(&self, name: &str) -> &str {
        self.path.get(name).map_or("", String::as_str)
    }

    pub async fn organization(&self) -> ApiResult<Organization> {
        organizations::find(&self.state.db, &self.app.id, self.part("org")).await
    }

    pub async fn log(&self, user_id: Option<&str>, action: &str, mut data: Value) {
        if let Some(admin) = &self.admin {
            return admin
                .log(&self.state, &self.app.id, user_id, action, data)
                .await;
        }
        data["by"] = json!("server_api");
        let (db, app_id) = (&self.state.db, &self.app.id);
        audit::log(db, app_id, user_id, action, &self.client, data).await;
    }
}

#[derive(Deserialize)]
struct Search {
    query: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

impl Search {
    fn page(&self) -> (i64, i64) {
        (
            self.limit.unwrap_or(50).clamp(1, 500),
            self.offset.unwrap_or(0).max(0),
        )
    }
}

async fn list(op: Operator, Query(search): Query<Search>) -> ApiResult<Json<Value>> {
    let (limit, offset) = search.page();
    let query = search.query.as_deref();
    let (db, app_id) = (&op.state.db, &op.app.id);
    let (rows, total) = organizations::list(db, app_id, query, limit, offset).await?;
    Ok(Json(json!({ "data": rows, "total": total })))
}

#[derive(Deserialize)]
struct Create {
    #[serde(flatten)]
    details: Details,
    /// A user to make its first admin.
    created_by: Option<String>,
}

async fn create(op: Operator, Json(body): Json<Create>) -> ApiResult<(StatusCode, Json<Value>)> {
    let db = &op.state.db;
    let creator = body.created_by.as_deref();
    if let Some(id) = creator {
        let user = crate::users::by_id(db, &op.app.id, id).await?;
        user.filter(|user| !user.guest)
            .ok_or_else(|| organizations::bad("unknown_user", "There's no user with that id."))?;
    }
    let made = organizations::create(db, &op.app, body.details, creator).await?;
    let data = json!({ "organization_id": made.id, "name": made.name });
    op.log(creator, "organization.created", data).await;
    Ok((StatusCode::CREATED, Json(json!(made))))
}

async fn one(op: Operator) -> ApiResult<Json<Organization>> {
    op.organization().await.map(Json)
}

async fn update(op: Operator, Json(body): Json<Details>) -> ApiResult<Json<Organization>> {
    let new = organizations::update(&op.state.db, &op.app.id, op.part("org"), body).await?;
    let data = json!({ "organization_id": new.id, "name": new.name });
    op.log(None, "organization.updated", data).await;
    Ok(Json(new))
}

async fn remove(op: Operator) -> ApiResult<StatusCode> {
    let gone = op.organization().await?;
    organizations::delete(&op.state.db, &op.app.id, &gone.id).await?;
    let data = json!({ "organization_id": gone.id, "name": gone.name });
    op.log(None, "organization.deleted", data).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn members(op: Operator, Query(search): Query<Search>) -> ApiResult<Json<Value>> {
    let organization = op.organization().await?;
    let (limit, offset) = search.page();
    let query = search.query.as_deref();
    let (rows, total) =
        organizations::members(&op.state.db, &organization.id, query, limit, offset).await?;
    Ok(Json(json!({ "data": rows, "total": total })))
}

fn member() -> String {
    MEMBER.into()
}

#[derive(Deserialize)]
struct Add {
    user_id: String,
    #[serde(default = "member")]
    role: String,
}

async fn add(op: Operator, Json(body): Json<Add>) -> ApiResult<StatusCode> {
    let to = op.organization().await?;
    let (user, role) = (&body.user_id, &body.role);
    organizations::add_member(&op.state.db, &op.app, &to.id, user, role).await?;
    let data = json!({ "organization_id": to.id, "name": to.name, "role": role });
    op.log(Some(user), "organization.member_added", data).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct RoleBody {
    role: String,
}

async fn set_role(op: Operator, Json(body): Json<RoleBody>) -> ApiResult<StatusCode> {
    change(&op, Some(&body.role)).await
}

async fn take_out(op: Operator) -> ApiResult<StatusCode> {
    change(&op, None).await
}

async fn change(op: &Operator, role: Option<&str>) -> ApiResult<StatusCode> {
    let of = op.organization().await?;
    let user = op.part("user");
    organizations::change_member(&op.state.db, &op.app, &of.id, user, role, By::App).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "role": role });
    let action = match role {
        Some(_) => "organization.role_changed",
        None => "organization.member_removed",
    };
    op.log(Some(user), action, data).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn invitations(op: Operator) -> ApiResult<Json<Value>> {
    let of = op.organization().await?;
    let rows = organizations::invitations(&op.state.db, &of.id).await?;
    Ok(Json(json!({ "data": rows })))
}

#[derive(Deserialize)]
pub struct Invite {
    pub emails: Vec<String>,
    #[serde(default = "member")]
    pub role: String,
}

async fn invite(op: Operator, Json(body): Json<Invite>) -> ApiResult<Json<Value>> {
    let to = op.organization().await?;
    let (emails, role) = (body.emails, body.role.as_str());
    let (invited, skipped) =
        organizations::invite(&op.state, &op.app, &to, emails, role, By::App).await?;
    for email in &invited {
        let data = json!({ "organization_id": to.id, "name": to.name, "email": email });
        op.log(None, "organization.invited", data).await;
    }
    Ok(Json(json!({ "invited": invited, "skipped": skipped })))
}

async fn uninvite(op: Operator) -> ApiResult<StatusCode> {
    let of = op.organization().await?;
    let email = organizations::uninvite(&op.state.db, &of.id, op.part("invitation")).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "email": email });
    op.log(None, "organization.uninvited", data).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn of_user(op: Operator) -> ApiResult<Json<Value>> {
    let list = organizations::of(&op.state.db, &op.app.id, op.part("user")).await?;
    let list: Vec<Value> = list
        .iter()
        .map(|m| {
            json!({ "id": m.id, "slug": m.slug, "name": m.name, "image_url": m.image_url, "role": m.role, "teams": m.teams })
        })
        .collect();
    Ok(Json(json!({ "data": list })))
}
