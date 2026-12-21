//! Google and GitHub sign-in. Each app brings its own OAuth credentials; a
//! development environment without any borrows ours.
//!
//! Providers only send people back to addresses listed with them, and ours
//! can't list every app's. So sign-ins with our credentials come back to one
//! shared address, which passes them on to the app that started them.

use anyhow::{Context, anyhow, bail};
use serde::Deserialize;

use crate::apps::{App, Environment};
use crate::config::ProviderCredentials;
use crate::{State, crypto};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider {
    Google,
    GitHub,
}

impl Provider {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "google" => Some(Self::Google),
            "github" => Some(Self::GitHub),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::GitHub => "github",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Google => "Google",
            Self::GitHub => "GitHub",
        }
    }

    pub fn enabled(self, app: &App) -> bool {
        match self {
            Self::Google => app.settings.methods.google,
            Self::GitHub => app.settings.methods.github,
        }
    }

    pub const ALL: [Self; 2] = [Self::Google, Self::GitHub];
}

pub struct Profile {
    pub subject: String,
    pub email: Option<String>,
    pub email_verified: bool,
    pub name: Option<String>,
    pub image_url: Option<String>,
}

/// The credentials a sign-in uses, and where the provider sends people back.
pub struct Connection {
    pub credentials: ProviderCredentials,
    pub redirect_uri: String,
}

pub async fn connection(
    state: &State,
    app: &App,
    provider: Provider,
) -> anyhow::Result<Option<Connection>> {
    let row: Option<(String, Vec<u8>)> = sqlx::query_as(
        "SELECT client_id, client_secret_enc FROM app_oauth_providers WHERE app_id = $1 AND provider = $2",
    )
    .bind(&app.id)
    .bind(provider.as_str())
    .fetch_optional(&state.db)
    .await?;
    if let Some((client_id, sealed)) = row {
        let secret = crypto::decrypt(&state.config.encryption_key, &sealed)?;
        return Ok(Some(Connection {
            credentials: ProviderCredentials {
                client_id,
                client_secret: String::from_utf8(secret)?,
            },
            redirect_uri: own_callback(state, &app.slug, provider),
        }));
    }
    Ok(
        shared(state, app.environment, provider).map(|credentials| Connection {
            credentials: credentials.clone(),
            redirect_uri: shared_callback(state, provider),
        }),
    )
}

/// What a developer lists at the provider for their own credentials.
pub fn own_callback(state: &State, slug: &str, provider: Provider) -> String {
    format!(
        "{}/oauth/{}/callback",
        state.config.app_origin(slug),
        provider.as_str()
    )
}

/// What we list at the provider for ours, once, for every app.
fn shared_callback(state: &State, provider: Provider) -> String {
    format!(
        "{}/shared/{}/callback",
        state.config.shared_origin,
        provider.as_str()
    )
}

pub fn authorize_url(
    state: &State,
    provider: Provider,
    credentials: &ProviderCredentials,
    redirect_uri: &str,
    state_param: &str,
    code_challenge: &str,
) -> String {
    let urls = &state.config.provider_urls;
    let (base, scope) = match provider {
        Provider::Google => (&urls.google_authorize, "openid email profile"),
        Provider::GitHub => (&urls.github_authorize, "read:user user:email"),
    };
    let mut url = url::Url::parse(base).expect("provider authorize url");
    url.query_pairs_mut()
        .append_pair("client_id", &credentials.client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", scope)
        .append_pair("state", state_param)
        .append_pair("code_challenge", code_challenge)
        .append_pair("code_challenge_method", "S256");
    if provider == Provider::Google {
        url.query_pairs_mut()
            .append_pair("prompt", "select_account");
    }
    url.to_string()
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    error: Option<String>,
}

pub async fn profile(
    state: &State,
    provider: Provider,
    credentials: &ProviderCredentials,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> anyhow::Result<Profile> {
    let urls = &state.config.provider_urls;
    let token_url = match provider {
        Provider::Google => &urls.google_token,
        Provider::GitHub => &urls.github_token,
    };
    let token: TokenResponse = state
        .http
        .post(token_url)
        .header("Accept", "application/json")
        .form(&[
            ("client_id", credentials.client_id.as_str()),
            ("client_secret", credentials.client_secret.as_str()),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code"),
            ("code_verifier", code_verifier),
        ])
        .send()
        .await?
        .json()
        .await
        .context("provider token response")?;
    let access_token = match (token.access_token, token.error) {
        (Some(token), _) => token,
        (None, error) => bail!("provider refused the code: {}", error.unwrap_or_default()),
    };

    match provider {
        Provider::Google => {
            #[derive(Deserialize)]
            struct Info {
                sub: String,
                email: Option<String>,
                email_verified: Option<bool>,
                name: Option<String>,
                picture: Option<String>,
            }
            let info: Info = state
                .http
                .get(&urls.google_userinfo)
                .bearer_auth(&access_token)
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            Ok(Profile {
                subject: info.sub,
                email: info.email,
                email_verified: info.email_verified.unwrap_or(false),
                name: info.name,
                image_url: info.picture,
            })
        }
        Provider::GitHub => {
            #[derive(Deserialize)]
            struct GitHubUser {
                id: i64,
                login: String,
                name: Option<String>,
                avatar_url: Option<String>,
            }
            #[derive(Deserialize)]
            struct GitHubEmail {
                email: String,
                primary: bool,
                verified: bool,
            }
            let user: GitHubUser = state
                .http
                .get(format!("{}/user", urls.github_api))
                .bearer_auth(&access_token)
                .header("Accept", "application/vnd.github+json")
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let emails: Vec<GitHubEmail> = state
                .http
                .get(format!("{}/user/emails", urls.github_api))
                .bearer_auth(&access_token)
                .header("Accept", "application/vnd.github+json")
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let primary = emails
                .into_iter()
                .find(|email| email.primary && email.verified);
            Ok(Profile {
                subject: user.id.to_string(),
                email_verified: primary.is_some(),
                email: primary.map(|email| email.email),
                name: user.name.or(Some(user.login)),
                image_url: user.avatar_url,
            })
        }
    }
}

/// Multivrs's own credentials for a provider, which only development
/// environments may use: people would see our name, not the app's.
pub fn shared(
    state: &State,
    environment: Environment,
    provider: Provider,
) -> Option<&ProviderCredentials> {
    if environment != Environment::Development {
        return None;
    }
    match provider {
        Provider::Google => state.config.dev_google.as_ref(),
        Provider::GitHub => state.config.dev_github.as_ref(),
    }
}

/// The client id an app set for itself, if it did.
pub async fn own_client_id(
    state: &State,
    app_id: &str,
    provider: Provider,
) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "SELECT client_id FROM app_oauth_providers WHERE app_id = $1 AND provider = $2",
    )
    .bind(app_id)
    .bind(provider.as_str())
    .fetch_optional(&state.db)
    .await
}

/// Whose credentials a provider would use: "own", "shared" or "none".
pub async fn source(
    state: &State,
    app_id: Option<&str>,
    environment: Environment,
    provider: Provider,
) -> sqlx::Result<&'static str> {
    if let Some(app_id) = app_id
        && own_client_id(state, app_id, provider).await?.is_some()
    {
        return Ok("own");
    }
    Ok(if shared(state, environment, provider).is_some() {
        "shared"
    } else {
        "none"
    })
}

pub async fn save_credentials(
    state: &State,
    app_id: &str,
    provider: Provider,
    client_id: &str,
    client_secret: &str,
) -> anyhow::Result<()> {
    if client_id.trim().is_empty() || client_secret.trim().is_empty() {
        return Err(anyhow!("client id and secret are required"));
    }
    let sealed = crypto::encrypt(&state.config.encryption_key, client_secret.as_bytes())?;
    sqlx::query(
        "INSERT INTO app_oauth_providers (app_id, provider, client_id, client_secret_enc) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (app_id, provider) DO UPDATE SET client_id = EXCLUDED.client_id, client_secret_enc = EXCLUDED.client_secret_enc",
    )
    .bind(app_id)
    .bind(provider.as_str())
    .bind(client_id.trim())
    .bind(sealed)
    .execute(&state.db)
    .await?;
    Ok(())
}
