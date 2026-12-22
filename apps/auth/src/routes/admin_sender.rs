//! An app's own mail server, as the dashboard manages it.

use axum::extract::{Path, State as AxState};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::admin::{Admin, load};
use crate::email::{self, sender};
use crate::error::{ApiError, ApiResult};
use crate::users::normalize_email;
use crate::{State, crypto};

pub fn router() -> Router<State> {
    Router::new()
        .route(
            "/admin/apps/{id}/sender",
            get(show).put(save).delete(remove),
        )
        .route("/admin/apps/{id}/sender/test", post(test))
}

fn problem(message: String) -> ApiError {
    ApiError::BadRequest("invalid_sender", message)
}

/// Everything but the password, which never comes back out.
async fn show(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let sender = sender::find(&state.db, &id).await?;
    Ok(Json(json!({ "sender": sender })))
}

#[derive(Deserialize)]
struct Save {
    host: String,
    port: u16,
    username: String,
    /// Left out, the saved one stays.
    password: Option<String>,
    from_address: String,
}

async fn save(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
    Json(body): Json<Save>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    let from = normalize_email(&body.from_address)
        .ok_or_else(|| problem("Enter the address your emails come from.".into()))?;
    let before = sender::find(&state.db, &id).await?;
    let password = body.password.filter(|password| !password.is_empty());
    let password_enc = match (password, &before) {
        (Some(password), _) => crypto::encrypt(&state.config.encryption_key, password.as_bytes())?,
        // A saved password goes only to the server it was given for.
        (None, Some(before))
            if before.host == body.host.trim() && before.username == body.username.trim() =>
        {
            before.password_enc.clone()
        }
        _ => return Err(problem("Enter the password for this server.".into())),
    };
    let new = sender::Sender {
        host: body.host.trim().to_ascii_lowercase(),
        port: i32::from(body.port),
        username: body.username.trim().into(),
        password_enc,
        from_address: from,
        failed_at: None,
        failure: None,
    };
    sender::check(&state, &new).await.map_err(problem)?;
    sender::save(&state.db, &id, &new).await?;
    admin
        .log(
            &state,
            &id,
            None,
            "sender.saved",
            json!({ "host": new.host }),
        )
        .await;
    Ok(Json(json!({ "sender": new })))
}

async fn remove(
    AxState(state): AxState<State>,
    admin: Admin,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load(&state, &id).await?;
    sqlx::query("DELETE FROM app_senders WHERE app_id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    admin
        .log(&state, &id, None, "sender.removed", json!({}))
        .await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Test {
    to: String,
}

/// Send one email through it, saying what the server said if it refuses.
async fn test(
    AxState(state): AxState<State>,
    _: Admin,
    Path(id): Path<String>,
    Json(body): Json<Test>,
) -> ApiResult<Json<Value>> {
    let app = load(&state, &id).await?;
    let to = normalize_email(&body.to)
        .ok_or_else(|| problem("Enter an address to send the test to.".into()))?;
    let sender = sender::find(&state.db, &id)
        .await?
        .ok_or_else(|| problem("Save your mail server first.".into()))?;
    if !state.limiter.allow(
        &format!("sender-test:{id}"),
        10,
        std::time::Duration::from_secs(600),
    ) {
        return Err(ApiError::TooManyRequests);
    }
    let sent = sender::send(&state, &app, &sender, &to, &email::test(app.display_name())).await;
    sent.map_err(|error| problem(format!("Your mail server refused it: {error}")))?;
    Ok(Json(json!({ "ok": true })))
}
