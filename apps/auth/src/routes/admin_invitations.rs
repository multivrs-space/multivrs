//! The admin API for an app's waitlist and invitations.

use axum::extract::{Path, Query, State as AxState};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::error::{ApiError, ApiResult};
use crate::routes::admin::{Admin, load};
use crate::{State, invitations, restrictions, users};

/// Addresses one request may invite.
const BATCH: usize = 50;

pub fn router() -> Router<State> {
    Router::new()
        .route("/admin/apps/{id}/invitations", get(list).post(invite))
        .route(
            "/admin/apps/{id}/invitations/{invitation_id}",
            delete(remove),
        )
}

#[derive(Deserialize)]
struct Search {
    status: Option<String>,
    query: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

async fn list(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
    Query(params): Query<Search>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let (rows, total) = invitations::list(
        &state.db,
        &id,
        params.status.as_deref().unwrap_or("waiting"),
        users::like_pattern(params.query.as_deref()).as_deref(),
        params.limit.unwrap_or(50).clamp(1, 200),
        params.offset.unwrap_or(0).max(0),
    )
    .await?;
    Ok(Json(json!({
        "data": rows,
        "total": total,
        "counts": invitations::counts(&state.db, &id).await?,
    })))
}

#[derive(Deserialize)]
struct Invite {
    emails: Vec<String>,
}

#[derive(Serialize)]
struct Skipped {
    email: String,
    reason: &'static str,
}

/// Invite addresses, whether or not they asked. Ones that can't be invited
/// come back with the reason; the rest still go out.
async fn invite(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(body): Json<Invite>,
) -> ApiResult<Json<Value>> {
    let app = load(&state, &id).await?;
    if body.emails.is_empty() || body.emails.len() > BATCH {
        return Err(ApiError::BadRequest(
            "invalid_emails",
            format!("Invite from 1 to {BATCH} people at a time."),
        ));
    }
    let left = invitations::DAILY_LIMIT - invitations::sent_today(&state.db, &id).await?;
    if body.emails.len() as i64 > left {
        return Err(ApiError::BadRequest(
            "too_many_invitations",
            format!(
                "An app can invite {} people a day. Try again tomorrow.",
                invitations::DAILY_LIMIT
            ),
        ));
    }
    let mut invited = Vec::new();
    let mut skipped = Vec::new();
    for typed in body.emails {
        let mut skip = |email: String, reason| skipped.push(Skipped { email, reason });
        let Some(email) = users::normalize_email(&typed) else {
            skip(typed, "Not an email address");
            continue;
        };
        if restrictions::blocked(&app.settings, &email).is_some() {
            skip(email, "Blocked from signing up");
        } else if users::by_email(&state.db, &id, &email).await?.is_some() {
            skip(email, "Already has an account");
        } else {
            match invitations::send(&state, &app, &email).await {
                Ok(true) => {
                    let data = json!({ "email": email });
                    admin.log(&state, &id, None, "invitation.sent", data).await;
                    invited.push(email);
                }
                Ok(false) => skip(email, "Invited a moment ago"),
                Err(error) => {
                    tracing::error!(?error, "send invitation");
                    skip(email, "The email couldn't be sent");
                }
            }
        }
    }
    Ok(Json(json!({ "invited": invited, "skipped": skipped })))
}

async fn remove(
    AxState(state): AxState<State>,
    admin: Admin,
    Path((id, invitation_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let email = invitations::remove(&state.db, &id, &invitation_id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let data = json!({ "email": email });
    admin
        .log(&state, &id, None, "invitation.removed", data)
        .await;
    Ok(StatusCode::NO_CONTENT)
}
