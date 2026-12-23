//! Multivrs Auth: sign-in, users and sessions for customer apps.
//!
//! Every app lives at `<slug>.<base domain>`. Its users sign in on hosted
//! pages there; its servers get short-lived ES256 tokens through the OAuth
//! 2.1 code flow with PKCE, and check them against the app's public keys.

pub mod account;
pub mod activity;
pub mod apps;
pub mod audit;
pub mod challenge;
pub mod claims;
pub mod config;
pub mod cookies;
pub mod crypto;
pub mod email;
pub mod email_domains;
pub mod error;
pub mod google;
pub mod guests;
pub mod hooks;
pub mod html;
pub mod import;
pub mod invitations;
pub mod keys;
pub mod log_stream;
pub mod openapi;
pub mod organizations;
pub mod outside;
pub mod passkeys;
pub mod providers;
pub mod ratelimit;
pub mod restrictions;
pub mod routes;
pub mod second_factor;
pub mod sessions;
pub mod steps;
pub mod teams;
pub mod users;
pub mod verify;
pub mod views;
pub mod webhooks;
pub mod words;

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
    /// For addresses customers choose.
    pub outside: reqwest::Client,
    pub google_keys: google::Keys,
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
    let outside = outside::client(config.allow_local_urls)?;
    Ok(Arc::new(AppState {
        db,
        config,
        mailer,
        limiter: RateLimiter::default(),
        http,
        outside,
        google_keys: google::Keys::default(),
    }))
}

pub fn router(state: State) -> Router {
    Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .merge(routes::hosted::router())
        .merge(routes::email_links::router())
        .merge(routes::entry::router())
        .merge(routes::account::router())
        .merge(routes::social::router())
        .merge(routes::passkeys::router())
        .merge(routes::waitlist::router())
        .merge(routes::two_factor::router())
        .merge(
            routes::oidc::router().layer(axum::middleware::from_fn_with_state(
                state.clone(),
                routes::oidc::browser_access,
            )),
        )
        .merge(
            routes::embedded::router().layer(axum::middleware::from_fn_with_state(
                state.clone(),
                routes::oidc::browser_access,
            )),
        )
        .merge(
            routes::me::router().layer(axum::middleware::from_fn_with_state(
                state.clone(),
                routes::oidc::browser_access,
            )),
        )
        .merge(
            routes::my_organizations::router()
                .merge(routes::groups::mine())
                .layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    routes::oidc::browser_access,
                )),
        )
        .merge(routes::server::router())
        .merge(openapi::router())
        .merge(routes::organizations::router())
        .merge(routes::groups::router())
        .merge(routes::admin::router())
        .merge(routes::admin_activity::router())
        .merge(routes::admin_invitations::router())
        .merge(routes::admin_webhooks::router())
        .merge(routes::admin_hooks::router())
        .merge(routes::admin_sender::router())
        .merge(routes::assets::router())
        .layer(axum::middleware::from_fn(words::speak))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            cookies::lock,
        ))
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
        "pending_profiles",
        "spent_proofs",
        "passkey_challenges",
        "verifications",
    ] {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE expires_at < now() - interval '1 day'"
        ))
        .execute(db)
        .await?;
    }
    sqlx::query(&format!(
        "DELETE FROM webhook_deliveries WHERE created_at < now() - interval '{} days'",
        webhooks::KEEP_DAYS
    ))
    .execute(db)
    .await?;
    guests::sweep(db).await?;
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
    tokio::spawn(webhooks::run(state.clone()));
    tokio::spawn(log_stream::run(state.clone()));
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
        // Our own edge has already worked out who it is.
        if let Some(ip) = from_edge(parts, state, "x-multivrs-client-ip")
            .and_then(|ip| ip.parse::<std::net::IpAddr>().ok())
        {
            return Ok(Self {
                ip: Some(ip.to_string()),
                user_agent: user_agent(parts),
            });
        }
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
            user_agent: user_agent(parts),
        })
    }
}

fn user_agent(parts: &Parts) -> Option<String> {
    let value = parts.headers.get(header::USER_AGENT)?;
    value.to_str().ok().map(str::to_string)
}

/// What our edge says about a request it passed on. From anyone else, nothing.
fn from_edge<'a>(parts: &'a Parts, state: &State, name: &str) -> Option<&'a str> {
    let secret = &state.config.proxy_secret;
    let shown = parts.headers.get("x-multivrs-proxy")?;
    if !crypto::equal(shown.as_bytes(), secret.as_bytes()) {
        return None;
    }
    parts.headers.get(name)?.to_str().ok()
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
        let host = from_edge(parts, state, "x-multivrs-host")
            .or_else(|| parts.headers.get(header::HOST)?.to_str().ok())
            .unwrap_or_default();
        let not_found = || {
            (
                StatusCode::NOT_FOUND,
                // For our edge, which has its own page for this.
                [("x-multivrs-no-app", "1")],
                html::plain_error("Not found", "There is no app at this address."),
            )
                .into_response()
        };
        let ours = state.config.slug_from_host(host);
        let found = match &ours {
            Some((slug, _)) => apps::by_slug(&state.db, slug).await,
            None => {
                let name = host.split(':').next().unwrap_or_default();
                apps::by_domain(&state.db, &name.to_ascii_lowercase()).await
            }
        };
        match found {
            Ok(Some(app)) => {
                let mut app = app.with_limits();
                app.came_to = Some(match ours {
                    Some((slug, base)) => format!("{slug}.{base}"),
                    None => app.domain.clone().unwrap_or_default(),
                });
                words::choose(&app);
                Ok(Self(app))
            }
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
