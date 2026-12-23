//! An API over each customer database. A request names its database by key;
//! it runs as a login that every table's access rules apply to, knowing only
//! who the person is.

mod access;
pub mod config;
mod databases;
mod documents;
mod error;
mod functions;
mod live;
mod query;
mod replication;
mod routes;
mod socket;
mod structure;
mod tokens;
mod work;

use std::sync::Arc;

use config::Config;
use databases::Databases;
use functions::Engines;
pub use functions::sandbox::serve_runner;
use live::Lives;
use sha2::{Digest, Sha256};
use tokens::Tokens;
use tokio::sync::watch;

pub struct State {
    databases: Databases,
    tokens: Tokens,
    lives: Lives,
    engines: Engines,
    /// Known by its hash, so comparing says nothing about it.
    control: [u8; 32],
    /// Turns true when we're about to stop, so sockets can move elsewhere.
    stopping: watch::Sender<bool>,
}

impl State {
    fn is_control(&self, token: &str) -> bool {
        <[u8; 32]>::from(Sha256::digest(token)) == self.control
    }
}

pub fn build_state(config: &Config) -> anyhow::Result<State> {
    Ok(State {
        databases: Databases::new(config)?,
        tokens: Tokens::new(config.allow_local_issuers)?,
        lives: Lives::default(),
        engines: Engines::new(config)?,
        control: Sha256::digest(&config.control_token).into(),
        stopping: watch::Sender::new(false),
    })
}

/// Answer requests until asked to stop, then finish the ones under way.
pub async fn serve(state: State, listener: tokio::net::TcpListener) -> anyhow::Result<()> {
    let stopping = state.stopping.clone();
    let state = Arc::new(state);
    tokio::spawn(functions::look_after(state.clone()));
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
