use serde_json::Value;
use sqlx::PgPool;

use crate::Client;

/// Record a security event. A failure to log never fails the request.
pub async fn log(
    db: &PgPool,
    app_id: &str,
    user_id: Option<&str>,
    action: &str,
    client: &Client,
    data: Value,
) {
    let result = sqlx::query("INSERT INTO audit_log (app_id, user_id, action, ip, user_agent, data) VALUES ($1, $2, $3, $4, $5, $6)")
        .bind(app_id)
        .bind(user_id)
        .bind(action)
        .bind(&client.ip)
        .bind(client.user_agent.as_deref().map(|ua| ua.chars().take(400).collect::<String>()))
        .bind(data)
        .execute(db)
        .await;
    if let Err(error) = result {
        tracing::warn!(?error, action, "audit log write failed");
    }
}
