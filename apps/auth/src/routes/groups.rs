//! An organization's email domains and teams: for the app's server and the
//! dashboard, and for the people in it from inside the app.

use axum::extract::Path;
use axum::http::StatusCode;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::me::Me;
use super::organizations::{BASES, Operator};
use crate::error::ApiResult;
use crate::organizations::{By, MANAGE, MANAGE_MEMBERS};
use crate::{State, email_domains, organizations, teams};

type Answer = ApiResult<Json<Value>>;

/// For the app's server and the dashboard.
pub fn router() -> Router<State> {
    let mut all = Router::new();
    for base in BASES {
        let one = format!("{base}/{{org}}");
        all = all
            .route(&format!("{one}/domains"), get(domains).post(add_domain))
            .route(
                &format!("{one}/domains/{{domain}}"),
                patch(change_domain).delete(remove_domain),
            )
            .route(
                &format!("{one}/domains/{{domain}}/verify"),
                post(verify_domain),
            )
            .route(&format!("{one}/teams"), get(list_teams).post(add_team))
            .route(
                &format!("{one}/teams/{{team}}"),
                patch(rename_team).delete(delete_team),
            )
            .route(
                &format!("{one}/teams/{{team}}/members/{{user}}"),
                put(join_team).delete(leave_team),
            );
    }
    all
}

/// For someone in the organization, from the app itself.
pub fn mine() -> Router<State> {
    const ONE: &str = "/v1/me/organizations/{org}";
    Router::new()
        .route(&format!("{ONE}/join"), post(my_join))
        .route(&format!("{ONE}/domains"), get(my_domains).post(my_add))
        .route(&format!("{ONE}/domains/{{domain}}"), post(my_change))
        .route(&format!("{ONE}/domains/{{domain}}/verify"), post(my_verify))
        .route(&format!("{ONE}/domains/{{domain}}/remove"), post(my_remove))
        .route(&format!("{ONE}/teams"), get(my_teams).post(my_add_team))
        .route(&format!("{ONE}/teams/{{team}}"), post(my_rename_team))
        .route(
            &format!("{ONE}/teams/{{team}}/remove"),
            post(my_delete_team),
        )
        .route(&format!("{ONE}/teams/{{team}}/members"), post(my_set_team))
}

#[derive(Deserialize)]
struct Named {
    name: String,
}

// ------------------------------------------------ the app's server

async fn domains(op: Operator) -> Answer {
    let of = op.organization().await?;
    Ok(Json(
        json!({ "data": email_domains::list(&op.state.db, &of.id).await? }),
    ))
}

async fn add_domain(
    op: Operator,
    Json(body): Json<email_domains::New>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    email_domains::on(&op.app)?;
    let of = op.organization().await?;
    let made = email_domains::add(&op.state.db, &op.app, &of.id, body, By::App).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "domain": made.domain });
    op.log(None, "organization.domain_added", data).await;
    Ok((StatusCode::CREATED, Json(json!(made))))
}

async fn change_domain(op: Operator, Json(body): Json<email_domains::Change>) -> Answer {
    let of = op.organization().await?;
    let id = op.part("domain");
    let now = email_domains::change(&op.state.db, &op.app, &of.id, id, body, By::App).await?;
    Ok(Json(json!(now)))
}

async fn verify_domain(op: Operator) -> Answer {
    let of = op.organization().await?;
    let id = op.part("domain");
    let now = email_domains::verify(&op.state, &op.app, &of.id, id, By::App).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "domain": now.domain });
    op.log(None, "organization.domain_verified", data).await;
    Ok(Json(json!(now)))
}

async fn remove_domain(op: Operator) -> ApiResult<StatusCode> {
    let of = op.organization().await?;
    let id = op.part("domain");
    let gone = email_domains::remove(&op.state.db, &op.app, &of.id, id, By::App).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "domain": gone });
    op.log(None, "organization.domain_removed", data).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_teams(op: Operator) -> Answer {
    let of = op.organization().await?;
    Ok(Json(
        json!({ "data": teams::list(&op.state.db, &of.id).await? }),
    ))
}

async fn add_team(
    op: Operator,
    Json(body): Json<teams::New>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    teams::on(&op.app)?;
    let of = op.organization().await?;
    let made = teams::create(&op.state.db, &of.id, body).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "team": made.name });
    op.log(None, "organization.team_created", data).await;
    Ok((StatusCode::CREATED, Json(json!(made))))
}

async fn rename_team(op: Operator, Json(body): Json<Named>) -> Answer {
    let of = op.organization().await?;
    let now = teams::rename(&op.state.db, &of.id, op.part("team"), &body.name).await?;
    Ok(Json(json!(now)))
}

async fn delete_team(op: Operator) -> ApiResult<StatusCode> {
    let of = op.organization().await?;
    let gone = teams::delete(&op.state.db, &of.id, op.part("team")).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "team": gone.name });
    op.log(None, "organization.team_deleted", data).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn join_team(op: Operator) -> ApiResult<StatusCode> {
    teams::on(&op.app)?;
    set_team(&op, true).await
}

async fn leave_team(op: Operator) -> ApiResult<StatusCode> {
    set_team(&op, false).await
}

async fn set_team(op: &Operator, inside: bool) -> ApiResult<StatusCode> {
    let of = op.organization().await?;
    let user = op.part("user");
    let team = teams::set_member(&op.state.db, &of.id, op.part("team"), user, inside).await?;
    let data = json!({ "organization_id": of.id, "name": of.name, "team": team.name });
    let action = match inside {
        true => "organization.team_joined",
        false => "organization.team_left",
    };
    op.log(Some(user), action, data).await;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------ people in it

fn done() -> Answer {
    Ok(Json(json!({ "ok": true })))
}

/// Take up an offer to join, because of their address.
async fn my_join(me: Me, Path(id): Path<String>) -> Answer {
    organizations::on(&me.app)?;
    let (db, app, user) = (&me.state.db, &me.app, &me.user.id);
    email_domains::accept(db, app, user, &id).await?;
    organizations::switch(db, app, &me.session.id, user, Some(&id)).await?;
    let place = me.place(&id).await?;
    let data = json!({ "role": place.role, "by": "email_domain" });
    me.log("organization.joined", &id, &place.name, data).await;
    done()
}

async fn my_domains(me: Me, Path(id): Path<String>) -> Answer {
    me.place_with(&id, MANAGE).await?;
    Ok(Json(
        json!({ "data": email_domains::list(&me.state.db, &id).await? }),
    ))
}

async fn my_add(me: Me, Path(id): Path<String>, Json(body): Json<email_domains::New>) -> Answer {
    email_domains::on(&me.app)?;
    let place = me.place_with(&id, MANAGE).await?;
    let by = By::Member(&me.user.id);
    let made = email_domains::add(&me.state.db, &me.app, &id, body, by).await?;
    let data = json!({ "domain": made.domain });
    me.log("organization.domain_added", &id, &place.name, data)
        .await;
    Ok(Json(json!(made)))
}

async fn my_change(
    me: Me,
    Path((id, domain)): Path<(String, String)>,
    Json(body): Json<email_domains::Change>,
) -> Answer {
    me.place_with(&id, MANAGE).await?;
    let by = By::Member(&me.user.id);
    let now = email_domains::change(&me.state.db, &me.app, &id, &domain, body, by).await?;
    Ok(Json(json!(now)))
}

async fn my_verify(me: Me, Path((id, domain)): Path<(String, String)>) -> Answer {
    let place = me.place_with(&id, MANAGE).await?;
    let by = By::Member(&me.user.id);
    let now = email_domains::verify(&me.state, &me.app, &id, &domain, by).await?;
    let data = json!({ "domain": now.domain });
    me.log("organization.domain_verified", &id, &place.name, data)
        .await;
    Ok(Json(json!(now)))
}

async fn my_remove(me: Me, Path((id, domain)): Path<(String, String)>) -> Answer {
    let place = me.place_with(&id, MANAGE).await?;
    let by = By::Member(&me.user.id);
    let gone = email_domains::remove(&me.state.db, &me.app, &id, &domain, by).await?;
    let data = json!({ "domain": gone });
    me.log("organization.domain_removed", &id, &place.name, data)
        .await;
    done()
}

/// Everyone in it can see which teams there are.
async fn my_teams(me: Me, Path(id): Path<String>) -> Answer {
    me.place(&id).await?;
    Ok(Json(
        json!({ "data": teams::list(&me.state.db, &id).await? }),
    ))
}

async fn my_add_team(me: Me, Path(id): Path<String>, Json(body): Json<teams::New>) -> Answer {
    teams::on(&me.app)?;
    let place = me.place_with(&id, MANAGE_MEMBERS).await?;
    let made = teams::create(&me.state.db, &id, body).await?;
    let data = json!({ "team": made.name });
    me.log("organization.team_created", &id, &place.name, data)
        .await;
    Ok(Json(json!(made)))
}

async fn my_rename_team(
    me: Me,
    Path((id, team)): Path<(String, String)>,
    Json(body): Json<Named>,
) -> Answer {
    me.place_with(&id, MANAGE_MEMBERS).await?;
    let now = teams::rename(&me.state.db, &id, &team, &body.name).await?;
    Ok(Json(json!(now)))
}

async fn my_delete_team(me: Me, Path((id, team)): Path<(String, String)>) -> Answer {
    let place = me.place_with(&id, MANAGE_MEMBERS).await?;
    let gone = teams::delete(&me.state.db, &id, &team).await?;
    let data = json!({ "team": gone.name });
    me.log("organization.team_deleted", &id, &place.name, data)
        .await;
    done()
}

#[derive(Deserialize)]
struct TeamMember {
    user_id: String,
    /// False takes them out.
    inside: bool,
}

async fn my_set_team(
    me: Me,
    Path((id, team)): Path<(String, String)>,
    Json(body): Json<TeamMember>,
) -> Answer {
    teams::on(&me.app)?;
    let place = me.place_with(&id, MANAGE_MEMBERS).await?;
    let TeamMember { user_id, inside } = body;
    let team = teams::set_member(&me.state.db, &id, &team, &user_id, inside).await?;
    let action = match inside {
        true => "organization.team_joined",
        false => "organization.team_left",
    };
    let data = json!({ "team": team.name, "user_id": user_id });
    me.log(action, &id, &place.name, data).await;
    done()
}
