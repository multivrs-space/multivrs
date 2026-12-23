//! An API over each customer database. A request names its database by key;
//! it runs as a login that every table's access rules apply to, knowing only
//! who the person is.

mod access;
pub mod config;
mod databases;
mod documents;
mod error;
mod live;
mod query;
mod replication;
mod routes;
mod socket;
mod tokens;

use config::Config;
use databases::Databases;
use live::Lives;
use tokens::Tokens;
use tokio::sync::watch;

pub struct State {
    databases: Databases,
    tokens: Tokens,
    lives: Lives,
    /// Turns true when we're about to stop, so sockets can move elsewhere.
    stopping: watch::Sender<bool>,
}

pub fn build_state(config: &Config) -> anyhow::Result<State> {
    Ok(State {
        databases: Databases::new(config)?,
        tokens: Tokens::new(config.allow_local_issuers)?,
        lives: Lives::default(),
        stopping: watch::Sender::new(false),
    })
}

/// Answer requests until asked to stop, then finish the ones under way.
pub async fn serve(state: State, listener: tokio::net::TcpListener) -> anyhow::Result<()> {
    let stopping = state.stopping.clone();
    let app = routes::router(state).fallback(routes::fallback);
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            stopped().await;
            stopping.send_replace(true);
        })
        .await?;
    Ok(())
}

async fn stopped() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
}
