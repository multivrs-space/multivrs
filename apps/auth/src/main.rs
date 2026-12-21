use std::time::Duration;

use multivrs_auth::config::Config;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();
    let config = Config::from_env()?;
    let listen = config.listen;
    let state = multivrs_auth::build_state(config).await?;
    let listener = tokio::net::TcpListener::bind(listen).await?;
    tracing::info!(%listen, "multivrs auth listening");
    let db = state.db.clone();
    tokio::spawn(async move {
        let mut hourly = tokio::time::interval(Duration::from_secs(3600));
        loop {
            hourly.tick().await;
            if let Err(error) = multivrs_auth::sweep(&db).await {
                tracing::warn!(?error, "sweep failed");
            }
        }
    });
    multivrs_auth::serve(state, listener).await?;
    Ok(())
}
