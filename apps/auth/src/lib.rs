//! Multivrs Auth: sign-in, users and sessions for customer apps.
//!
//! Every app lives at `<slug>.<base domain>`. Its users sign in on hosted
//! pages there; its servers get short-lived ES256 tokens through the OAuth
//! 2.1 code flow with PKCE, and check them against the app's public keys.

pub mod activity;
pub mod apps;
pub mod audit;
pub mod config;
pub mod crypto;
pub mod email;
pub mod error;
pub mod html;
pub mod invitations;
pub mod keys;
pub mod passkeys;
pub mod providers;
pub mod ratelimit;
pub mod restrictions;
pub mod routes;
pub mod second_factor;
pub mod sessions;
pub mod steps;
pub mod users;
pub mod verify;
pub mod views;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tower_http::trace::TraceLayer;

use crate::apps::App;
use crate::config::Config;
use crate::email::Mailer;
use crate::ratelimit::RateLimiter;

pub struct AppState {
    pub db: PgPool,
    pub config: Config,
    pub mailer: Mailer,
    pub limiter: RateLimiter,
    pub http: reqwest::Client,
}

pub type State = Arc<AppState>;

pub async fn build_state(config: Config) -> anyhow::Result<State> {
    let db = PgPoolOptions::new()
        .max_connections(20)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&config.database_url)
        .await?;
    sqlx::migrate!("./migrations").run(&db).await?;
    let mailer = Mailer::from_config(&config.email)?;
    let http = reqwest::Client::builder()
        .user_agent("multivrs-auth")
        .timeout(Duration::from_secs(10))
        .build()?;
    Ok(Arc::new(AppState {
        db,
        config,
        mailer,
        limiter: RateLimiter::default(),
        http,
    }))
}

pub fn router(state: State) -> Router {
    Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .merge(routes::hosted::router())
        .merge(routes::email_links::router())
        .merge(routes::passkeys::router())
        .merge(routes::waitlist::router())
        .merge(routes::two_factor::router())
        .merge(routes::oidc::router().layer(axum::middleware::from_fn_with_state(
            state.clone(),
            routes::oidc::browser_access,
        )))
        .merge(routes::embedded::router().layer(axum::middleware::from_fn_with_state(
            state.clone(),
            routes::oidc::browser_access,
        )))
        .merge(routes::server::router())
        .merge(routes::admin::router())
        .merge(routes::admin_activity::router())
        .merge(routes::admin_invitations::router())
        .merge(routes::assets::router())
        .layer(axum::middleware::map_response(security_headers))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Headers for every response. The hosted pages load only their own
/// stylesheet, script and font, and can never be framed (no clickjacking).
async fn security_headers(mut response: Response) -> Response {
    let headers = response.headers_mut();
    let set = |headers: &mut axum::http::HeaderMap, name: &'static str, value: &'static str| {
        headers
            .entry(name)
            .or_insert(axum::http::HeaderValue::from_static(value));
    };
    set(
        headers,
        "content-security-policy",
        "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; \
         img-src 'self' https: data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    set(headers, "x-frame-options", "DENY");
    set(headers, "x-content-type-options", "nosniff");
    set(
        headers,
        "referrer-policy",
        "strict-origin-when-cross-origin",
    );
    set(
        headers,
        "permissions-policy",
        "camera=(), microphone=(), geolocation=(), interest-cohort=()",
    );
    if !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(
            header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("no-store"),
        );
    }
    response
}

/// Clear out what has expired, so short-lived rows never pile up.
pub async fn sweep(db: &PgPool) -> sqlx::Result<()> {
    for table in [
        "oauth_states",
        "pending_sign_ins",
        "passkey_challenges",
        "verifications",
    ] {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE expires_at < now() - interval '1 day'"
        ))
        .execute(db)
        .await?;
    }
    // Long enough for a year of monthly charts and the month before. Sign-ups
    // stay: the all-time totals count them.
    sqlx::query(&format!(
        "DELETE FROM audit_log WHERE at < now() - interval '{KEEP_ACTIVITY_DAYS} days' \
         AND action <> 'user.created'"
    ))
    .execute(db)
    .await?;
    for table in ["user_days", "email_counts"] {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE day < current_date - {KEEP_ACTIVITY_DAYS}"
        ))
        .execute(db)
        .await?;
    }
    Ok(())
}

/// How long the activity log and daily activity are kept.
pub const KEEP_ACTIVITY_DAYS: i32 = 400;

pub async fn serve(state: State, listener: tokio::net::TcpListener) -> std::io::Result<()> {
    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
}

/// Who is calling: their address and browser, for limits and the audit log.
#[derive(Clone, Debug)]
pub struct Client {
    pub ip: Option<String>,
    pub user_agent: Option<String>,
}

impl FromRequestParts<State> for Client {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Self::Rejection> {
        // A proxy adds to the end of a list, so the last entry is the one it
        // saw itself; anything before that came from the visitor.
        let forwarded = state
            .config
            .client_ip_header
            .as_deref()
            .and_then(|name| parts.headers.get_all(name).iter().next_back())
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit(',').next())
            .and_then(|ip| ip.trim().parse::<std::net::IpAddr>().ok())
            .map(|ip| ip.to_string());
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|info| info.0.ip().to_string());
        Ok(Self {
            ip: forwarded.or(peer),
            user_agent: parts
                .headers
                .get(header::USER_AGENT)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string),
        })
    }
}

impl Client {
    pub fn key(&self) -> &str {
        self.ip.as_deref().unwrap_or("unknown")
    }
}

/// The app whose domain the request came to.
pub struct HostApp(pub App);

impl FromRequestParts<State> for HostApp {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Self::Rejection> {
        let host = parts
            .headers
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        let not_found = || {
            (
                StatusCode::NOT_FOUND,
                html::plain_error("Not found", "There is no app at this address."),
            )
                .into_response()
        };
        let Some(slug) = state.config.slug_from_host(host) else {
            return Err(not_found());
        };
        match apps::by_slug(&state.db, &slug).await {
            Ok(Some(app)) => Ok(Self(app.with_limits())),
            Ok(None) => Err(not_found()),
            Err(error) => {
                tracing::error!(?error, "load app");
                Err((
                    StatusCode::SERVICE_UNAVAILABLE,
                    html::plain_error("Unavailable", "Try again in a moment."),
                )
                    .into_response())
            }
        }
    }
}
