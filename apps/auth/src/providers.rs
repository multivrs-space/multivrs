//! Signing in with an account from somewhere else: the providers we know, and
//! any other OAuth or OpenID Connect one a developer describes. Each app
//! brings its own credentials; a development environment without any borrows
//! ours for Google and GitHub.
//!
//! Providers only send people back to addresses listed with them, and ours
//! can't list every app's. So sign-ins with our credentials come back to one
//! shared address, which passes them on to the app that started them.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use anyhow::{Context, anyhow, bail};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::Utc;
use p256::ecdsa::SigningKey;
use p256::pkcs8::DecodePrivateKey;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::apps::{App, AppSettings, CustomProvider, Environment};
use crate::config::ProviderCredentials;
use crate::{State, crypto, keys};

/// How to ask a provider who someone is.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Ask {
    Get,
    Post,
    /// A GraphQL query.
    Query(&'static str),
    /// The token response already says.
    Token,
}

struct Spec {
    id: &'static str,
    label: &'static str,
    authorize: &'static str,
    token: &'static str,
    user: &'static str,
    ask: Ask,
    scope: &'static str,
    /// Takes a PKCE challenge. The others ignore or refuse one.
    pkce: bool,
    /// Wants the client's credentials in a header, not the form.
    basic: bool,
    /// Sent along to the provider's own page.
    extra: &'static [(&'static str, &'static str)],
}

const SPEC: Spec = Spec {
    id: "",
    label: "",
    authorize: "",
    token: "",
    user: "",
    ask: Ask::Get,
    scope: "openid email profile",
    pkce: true,
    basic: false,
    extra: &[],
};

static SPECS: [Spec; 29] = [
    Spec {
        id: "google",
        label: "Google",
        authorize: "https://accounts.google.com/o/oauth2/v2/auth",
        token: "https://oauth2.googleapis.com/token",
        user: "https://openidconnect.googleapis.com/v1/userinfo",
        extra: &[("prompt", "select_account")],
        ..SPEC
    },
    Spec {
        id: "github",
        label: "GitHub",
        authorize: "https://github.com/login/oauth/authorize",
        token: "https://github.com/login/oauth/access_token",
        user: "https://api.github.com/user",
        scope: "read:user user:email",
        ..SPEC
    },
    Spec {
        id: "apple",
        label: "Apple",
        authorize: "https://appleid.apple.com/auth/authorize",
        token: "https://appleid.apple.com/auth/token",
        ask: Ask::Token,
        scope: "name email",
        pkce: false,
        extra: &[("response_mode", "form_post")],
        ..SPEC
    },
    Spec {
        id: "microsoft",
        label: "Microsoft",
        authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        ask: Ask::Token,
        extra: &[("prompt", "select_account")],
        ..SPEC
    },
    Spec {
        id: "facebook",
        label: "Facebook",
        authorize: "https://www.facebook.com/v23.0/dialog/oauth",
        token: "https://graph.facebook.com/v23.0/oauth/access_token",
        user: "https://graph.facebook.com/v23.0/me?fields=id,name,email,picture.type(large)",
        scope: "email public_profile",
        pkce: false,
        ..SPEC
    },
    Spec {
        id: "x",
        label: "X",
        authorize: "https://x.com/i/oauth2/authorize",
        token: "https://api.x.com/2/oauth2/token",
        user: "https://api.x.com/2/users/me?user.fields=profile_image_url,confirmed_email",
        scope: "users.read tweet.read users.email",
        basic: true,
        ..SPEC
    },
    Spec {
        id: "linkedin",
        label: "LinkedIn",
        authorize: "https://www.linkedin.com/oauth/v2/authorization",
        token: "https://www.linkedin.com/oauth/v2/accessToken",
        user: "https://api.linkedin.com/v2/userinfo",
        pkce: false,
        ..SPEC
    },
    Spec {
        id: "discord",
        label: "Discord",
        authorize: "https://discord.com/oauth2/authorize",
        token: "https://discord.com/api/oauth2/token",
        user: "https://discord.com/api/users/@me",
        scope: "identify email",
        ..SPEC
    },
    Spec {
        id: "gitlab",
        label: "GitLab",
        authorize: "https://gitlab.com/oauth/authorize",
        token: "https://gitlab.com/oauth/token",
        user: "https://gitlab.com/oauth/userinfo",
        ..SPEC
    },
    Spec {
        id: "slack",
        label: "Slack",
        authorize: "https://slack.com/openid/connect/authorize",
        token: "https://slack.com/api/openid.connect.token",
        user: "https://slack.com/api/openid.connect.userInfo",
        pkce: false,
        ..SPEC
    },
    Spec {
        id: "notion",
        label: "Notion",
        authorize: "https://api.notion.com/v1/oauth/authorize",
        token: "https://api.notion.com/v1/oauth/token",
        ask: Ask::Token,
        scope: "",
        pkce: false,
        basic: true,
        extra: &[("owner", "user")],
        ..SPEC
    },
    Spec {
        id: "linear",
        label: "Linear",
        authorize: "https://linear.app/oauth/authorize",
        token: "https://api.linear.app/oauth/token",
        user: "https://api.linear.app/graphql",
        ask: Ask::Query("{ viewer { id name email avatarUrl } }"),
        scope: "read",
        ..SPEC
    },
    Spec {
        id: "spotify",
        label: "Spotify",
        authorize: "https://accounts.spotify.com/authorize",
        token: "https://accounts.spotify.com/api/token",
        user: "https://api.spotify.com/v1/me",
        scope: "user-read-email",
        basic: true,
        ..SPEC
    },
    Spec {
        id: "twitch",
        label: "Twitch",
        authorize: "https://id.twitch.tv/oauth2/authorize",
        token: "https://id.twitch.tv/oauth2/token",
        user: "https://api.twitch.tv/helix/users",
        scope: "user:read:email",
        ..SPEC
    },
    Spec {
        id: "tiktok",
        label: "TikTok",
        authorize: "https://www.tiktok.com/v2/auth/authorize/",
        token: "https://open.tiktokapis.com/v2/oauth/token/",
        user: "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url",
        scope: "user.info.basic",
        pkce: false,
        ..SPEC
    },
    Spec {
        id: "reddit",
        label: "Reddit",
        authorize: "https://www.reddit.com/api/v1/authorize",
        token: "https://www.reddit.com/api/v1/access_token",
        user: "https://oauth.reddit.com/api/v1/me",
        scope: "identity",
        pkce: false,
        basic: true,
        extra: &[("duration", "temporary")],
        ..SPEC
    },
    Spec {
        id: "zoom",
        label: "Zoom",
        authorize: "https://zoom.us/oauth/authorize",
        token: "https://zoom.us/oauth/token",
        user: "https://api.zoom.us/v2/users/me",
        // Picked in the Zoom app itself.
        scope: "",
        basic: true,
        ..SPEC
    },
    Spec {
        id: "dropbox",
        label: "Dropbox",
        authorize: "https://www.dropbox.com/oauth2/authorize",
        token: "https://api.dropboxapi.com/oauth2/token",
        user: "https://api.dropboxapi.com/2/users/get_current_account",
        ask: Ask::Post,
        scope: "account_info.read",
        ..SPEC
    },
    Spec {
        id: "figma",
        label: "Figma",
        authorize: "https://www.figma.com/oauth",
        token: "https://api.figma.com/v1/oauth/token",
        user: "https://api.figma.com/v1/me",
        scope: "current_user:read",
        basic: true,
        ..SPEC
    },
    Spec {
        id: "atlassian",
        label: "Atlassian",
        authorize: "https://auth.atlassian.com/authorize",
        token: "https://auth.atlassian.com/oauth/token",
        user: "https://api.atlassian.com/me",
        scope: "read:me",
        extra: &[("audience", "api.atlassian.com"), ("prompt", "consent")],
        ..SPEC
    },
    Spec {
        id: "salesforce",
        label: "Salesforce",
        authorize: "https://login.salesforce.com/services/oauth2/authorize",
        token: "https://login.salesforce.com/services/oauth2/token",
        user: "https://login.salesforce.com/services/oauth2/userinfo",
        ..SPEC
    },
    Spec {
        id: "vercel",
        label: "Vercel",
        authorize: "https://vercel.com/oauth/authorize",
        token: "https://api.vercel.com/login/oauth/token",
        user: "https://api.vercel.com/login/oauth/userinfo",
        ..SPEC
    },
    Spec {
        id: "huggingface",
        label: "Hugging Face",
        authorize: "https://huggingface.co/oauth/authorize",
        token: "https://huggingface.co/oauth/token",
        user: "https://huggingface.co/oauth/userinfo",
        ..SPEC
    },
    Spec {
        id: "roblox",
        label: "Roblox",
        authorize: "https://apis.roblox.com/oauth/v1/authorize",
        token: "https://apis.roblox.com/oauth/v1/token",
        user: "https://apis.roblox.com/oauth/v1/userinfo",
        scope: "openid profile",
        ..SPEC
    },
    Spec {
        id: "kick",
        label: "Kick",
        authorize: "https://id.kick.com/oauth/authorize",
        token: "https://id.kick.com/oauth/token",
        user: "https://api.kick.com/public/v1/users",
        scope: "user:read",
        ..SPEC
    },
    Spec {
        id: "line",
        label: "LINE",
        authorize: "https://access.line.me/oauth2/v2.1/authorize",
        token: "https://api.line.me/oauth2/v2.1/token",
        user: "https://api.line.me/oauth2/v2.1/userinfo",
        ..SPEC
    },
    Spec {
        id: "kakao",
        label: "Kakao",
        authorize: "https://kauth.kakao.com/oauth/authorize",
        token: "https://kauth.kakao.com/oauth/token",
        user: "https://kapi.kakao.com/v2/user/me",
        // Picked in the Kakao app itself.
        scope: "",
        ..SPEC
    },
    Spec {
        id: "naver",
        label: "Naver",
        authorize: "https://nid.naver.com/oauth2.0/authorize",
        token: "https://nid.naver.com/oauth2.0/token",
        user: "https://openapi.naver.com/v1/nid/me",
        // Picked in the Naver app itself.
        scope: "",
        pkce: false,
        ..SPEC
    },
    Spec {
        id: "paypal",
        label: "PayPal",
        authorize: "https://www.paypal.com/signin/authorize",
        token: "https://api-m.paypal.com/v1/oauth2/token",
        user: "https://api-m.paypal.com/v1/identity/openidconnect/userinfo?schema=openid",
        pkce: false,
        basic: true,
        ..SPEC
    },
];

/// A provider's mark, as one path.
#[derive(Deserialize)]
pub struct Icon {
    /// Its brand colour; none for marks that take the text's colour.
    pub color: Option<String>,
    #[serde(rename = "box")]
    pub view_box: String,
    pub path: String,
}

static ICONS: LazyLock<BTreeMap<String, Icon>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../assets/provider-icons.json")).expect("provider icons")
});

/// Custom providers' ids, so they never meet one we add later.
pub const CUSTOM: &str = "custom_";

#[derive(Clone)]
enum Kind {
    Known(&'static Spec),
    Custom(CustomProvider),
}

#[derive(Clone)]
pub struct Provider(Kind);

impl Provider {
    /// One we know, by its id.
    pub fn known(id: &str) -> Option<Self> {
        SPECS
            .iter()
            .find(|spec| spec.id == id)
            .map(|spec| Self(Kind::Known(spec)))
    }

    /// One we know, or one these settings describe.
    pub fn find(settings: &AppSettings, id: &str) -> Option<Self> {
        Self::known(id).or_else(|| {
            settings
                .custom_providers
                .iter()
                .find(|custom| custom.id == id)
                .map(|custom| Self(Kind::Custom(custom.clone())))
        })
    }

    /// Every provider an app could turn on, in the order people see them.
    pub fn all(settings: &AppSettings) -> Vec<Self> {
        let custom = settings.custom_providers.iter().cloned().map(Kind::Custom);
        SPECS
            .iter()
            .map(Kind::Known)
            .chain(custom)
            .map(Self)
            .collect()
    }

    pub fn on(settings: &AppSettings) -> Vec<Self> {
        Self::all(settings)
            .into_iter()
            .filter(|provider| settings.methods.has(provider.id()))
            .collect()
    }

    /// One people can sign in to this app with.
    pub fn usable(app: &App, id: &str) -> Option<Self> {
        Self::find(&app.settings, id).filter(|provider| app.settings.methods.has(provider.id()))
    }

    pub fn id(&self) -> &str {
        match &self.0 {
            Kind::Known(spec) => spec.id,
            Kind::Custom(custom) => &custom.id,
        }
    }

    pub fn label(&self) -> &str {
        match &self.0 {
            Kind::Known(spec) => spec.label,
            Kind::Custom(custom) => &custom.name,
        }
    }

    pub fn custom(&self) -> Option<&CustomProvider> {
        match &self.0 {
            Kind::Known(_) => None,
            Kind::Custom(custom) => Some(custom),
        }
    }

    /// Google's own mark has four colours, so pages draw that one themselves.
    pub fn icon(&self) -> Option<&'static Icon> {
        ICONS.get(self.id())
    }

    /// For a form outside our pages to draw its button with.
    pub fn describe(&self) -> Value {
        json!({
            "id": self.id(),
            "label": self.label(),
            "icon": self.icon().map(|icon| json!({
                "box": icon.view_box, "path": icon.path, "color": icon.color,
            })),
            "icon_url": self.custom().and_then(|custom| custom.icon_url.as_deref()),
        })
    }
}

pub struct Profile {
    pub subject: String,
    pub email: Option<String>,
    /// The provider says the address was proved to be theirs.
    pub email_verified: bool,
    pub name: Option<String>,
    pub image_url: Option<String>,
}

pub type Options = BTreeMap<String, String>;

/// The credentials a sign-in uses, and where the provider sends people back.
pub struct Connection {
    pub credentials: ProviderCredentials,
    pub options: Options,
    pub redirect_uri: String,
}

pub async fn connection(
    state: &State,
    app: &App,
    provider: &Provider,
) -> anyhow::Result<Option<Connection>> {
    let row: Option<(String, Vec<u8>, sqlx::types::Json<Options>)> = sqlx::query_as(
        "SELECT client_id, client_secret_enc, options FROM app_oauth_providers WHERE app_id = $1 AND provider = $2",
    )
    .bind(&app.id)
    .bind(provider.id())
    .fetch_optional(&state.db)
    .await?;
    if let Some((client_id, sealed, options)) = row {
        let secret = crypto::decrypt(&state.config.encryption_key, &sealed)?;
        return Ok(Some(Connection {
            credentials: ProviderCredentials {
                client_id,
                client_secret: String::from_utf8(secret)?,
            },
            options: options.0,
            redirect_uri: own_callback(state, app, provider),
        }));
    }
    Ok(
        shared(state, app.environment, provider).map(|credentials| Connection {
            credentials: credentials.clone(),
            options: Options::new(),
            redirect_uri: format!(
                "{}/shared/{}/callback",
                state.config.shared_origin,
                provider.id()
            ),
        }),
    )
}

/// What a developer lists at the provider for their own credentials.
pub fn own_callback(state: &State, app: &App, provider: &Provider) -> String {
    format!(
        "{}/oauth/{}/callback",
        app.origin(&state.config),
        provider.id()
    )
}

struct Endpoints {
    authorize: String,
    token: String,
    user: String,
}

fn endpoints(state: &State, provider: &Provider, options: &Options) -> Endpoints {
    let spec = match &provider.0 {
        Kind::Custom(custom) => {
            return Endpoints {
                authorize: custom.authorize_url.clone(),
                token: custom.token_url.clone(),
                user: custom.userinfo_url.clone(),
            };
        }
        Kind::Known(spec) => spec,
    };
    if let Some(base) = &state.config.test_providers {
        let id = spec.id;
        let user = if id == "github" {
            "api/user"
        } else {
            "userinfo"
        };
        return Endpoints {
            authorize: format!("{base}/{id}/authorize"),
            token: format!("{base}/{id}/token"),
            user: format!("{base}/{id}/{user}"),
        };
    }
    let place = |url: &str| match options.get("tenant") {
        Some(tenant) if spec.id == "microsoft" => url.replace("/common/", &format!("/{tenant}/")),
        _ => url.to_string(),
    };
    Endpoints {
        authorize: place(spec.authorize),
        token: place(spec.token),
        user: spec.user.to_string(),
    }
}

pub fn authorize_url(
    state: &State,
    provider: &Provider,
    connection: &Connection,
    state_param: &str,
    code_challenge: &str,
) -> anyhow::Result<String> {
    let Endpoints { authorize, .. } = endpoints(state, provider, &connection.options);
    let mut url = url::Url::parse(&authorize).context("provider authorize url")?;
    let (scope, pkce, extra) = match &provider.0 {
        Kind::Known(spec) => (spec.scope, spec.pkce, spec.extra),
        Kind::Custom(custom) => (custom.scopes.as_str(), true, &[][..]),
    };
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair(client_param(provider), &connection.credentials.client_id)
            .append_pair("redirect_uri", &connection.redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("state", state_param);
        if !scope.is_empty() {
            query.append_pair("scope", scope);
        }
        if pkce {
            query
                .append_pair("code_challenge", code_challenge)
                .append_pair("code_challenge_method", "S256");
        }
        query.extend_pairs(extra);
    }
    Ok(url.into())
}

/// TikTok's own name for the client id.
fn client_param(provider: &Provider) -> &'static str {
    if provider.id() == "tiktok" {
        "client_key"
    } else {
        "client_id"
    }
}

/// Reads an answer of a sensible size; customers' servers are strangers.
async fn read_json(mut response: reqwest::Response) -> anyhow::Result<Value> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        body.extend_from_slice(&chunk);
        if body.len() > 512 * 1024 {
            bail!("the answer is too long");
        }
    }
    serde_json::from_slice(&body).context("the answer isn't JSON")
}

/// What a token says, unchecked: only for one that came straight from the
/// provider over TLS, which is proof enough of who wrote it.
fn claims(token: &Value) -> Value {
    token["id_token"]
        .as_str()
        .and_then(|jwt| jwt.split('.').nth(1))
        .and_then(|part| URL_SAFE_NO_PAD.decode(part.trim_end_matches('=')).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null)
}

/// Apple has no client secret: each request signs one with the private key.
fn apple_secret(client_id: &str, options: &Options, private_key: &str) -> anyhow::Result<String> {
    let option = |name: &str| options.get(name).context("Apple's team or key is missing");
    let now = Utc::now().timestamp();
    Ok(keys::sign_with(
        &apple_key(private_key)?,
        option("key_id")?,
        &json!({
            "iss": option("team_id")?,
            "iat": now,
            "exp": now + 300,
            "aud": "https://appleid.apple.com",
            "sub": client_id,
        }),
    ))
}

fn apple_key(pem: &str) -> anyhow::Result<SigningKey> {
    let der: String = pem
        .lines()
        .filter(|line| !line.contains("-----"))
        .flat_map(|line| line.chars().filter(|c| !c.is_whitespace()))
        .collect();
    SigningKey::from_pkcs8_der(&STANDARD.decode(der)?).map_err(|_| anyhow!("not a private key"))
}

pub async fn profile(
    state: &State,
    provider: &Provider,
    connection: &Connection,
    code: &str,
    code_verifier: &str,
) -> anyhow::Result<Profile> {
    let Connection {
        credentials,
        options,
        redirect_uri,
    } = connection;
    let ProviderCredentials {
        client_id,
        client_secret,
    } = credentials;
    let at = endpoints(state, provider, options);
    let (http, ask, pkce, basic) = match &provider.0 {
        Kind::Known(spec) => (&state.http, spec.ask, spec.pkce, spec.basic),
        Kind::Custom(custom) => (&state.outside, Ask::Get, true, custom.basic_auth),
    };
    let id = provider.id();
    let secret = if id == "apple" && state.config.test_providers.is_none() {
        apple_secret(client_id, options, client_secret)?
    } else {
        client_secret.clone()
    };
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
    ];
    if pkce {
        form.push(("code_verifier", code_verifier));
    }
    let mut request = http.post(&at.token).header("Accept", "application/json");
    if basic {
        request = request.basic_auth(client_id, Some(&secret));
    } else {
        form.push((client_param(provider), client_id));
        form.push(("client_secret", &secret));
    }
    request = if id == "notion" {
        let body: BTreeMap<_, _> = form.into_iter().collect();
        request.json(&body)
    } else {
        request.form(&form)
    };
    let token = read_json(request.send().await?)
        .await
        .context("provider token response")?;
    let Some(access_token) = token["access_token"].as_str() else {
        bail!("provider refused the code: {}", token["error"]);
    };

    let mut request = match ask {
        Ask::Token => return read(provider, options, &token, &token),
        Ask::Get => http.get(&at.user),
        Ask::Post => http.post(&at.user),
        Ask::Query(query) => http.post(&at.user).json(&json!({ "query": query })),
    }
    .bearer_auth(access_token)
    .header("Accept", "application/json");
    if id == "twitch" {
        request = request.header("Client-Id", client_id);
    }
    let mut user = read_json(request.send().await?.error_for_status()?).await?;
    if id == "github" {
        let emails = http
            .get(format!("{}/emails", at.user))
            .bearer_auth(access_token)
            .send()
            .await?
            .error_for_status()?;
        user["emails"] = read_json(emails).await?;
    }
    read(provider, options, &user, &token)
}

/// Yes, however a provider spells it.
fn yes(value: &Value) -> bool {
    match value {
        Value::Bool(yes) => *yes,
        Value::Number(number) => number.as_i64() == Some(1),
        Value::String(text) => matches!(text.as_str(), "true" | "1"),
        _ => false,
    }
}

/// Microsoft's own accounts, such as Outlook's, whose addresses it checks.
const MICROSOFT_PERSONAL: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";

/// Who a provider says this is. An address counts as verified only where the
/// provider says so; anything less is asked to prove it with a code.
fn read(
    provider: &Provider,
    options: &Options,
    user: &Value,
    token: &Value,
) -> anyhow::Result<Profile> {
    let id_token = claims(token);
    let id = provider.id();
    // Where the person is in the answer.
    let from = match id {
        "x" => &user["data"],
        "tiktok" => &user["data"]["user"],
        "twitch" | "kick" => &user["data"][0],
        "linear" => &user["data"]["viewer"],
        "naver" => &user["response"],
        "notion" => &user["owner"]["user"],
        "apple" | "microsoft" => &id_token,
        _ => user,
    };
    let text = |value: &Value| match value {
        Value::String(text) if !text.trim().is_empty() => Some(text.trim().to_string()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    };
    let any = |names: &[&str]| names.iter().find_map(|name| text(&from[*name]));
    let subject = any(match id {
        "tiktok" => &["open_id"],
        "dropbox" | "atlassian" => &["account_id"],
        "kick" => &["user_id"],
        "paypal" => &["sub", "user_id"],
        _ => &["sub", "id"],
    })
    .context("the provider didn't say who this is")?;

    let account = &from["kakao_account"];
    let (email, verified) = match id {
        "x" => (any(&["confirmed_email"]), true),
        "github" => {
            let primary = from["emails"].as_array().and_then(|emails| {
                emails
                    .iter()
                    .find(|email| yes(&email["primary"]) && yes(&email["verified"]))
            });
            (primary.and_then(|email| text(&email["email"])), true)
        }
        // Only ever gives out an address its owner has verified.
        "twitch" => (any(&["email"]), true),
        "discord" | "zoom" => (any(&["email"]), yes(&from["verified"])),
        // A work directory's admin can write any address on an account, so
        // one counts only when Microsoft vouches for it, or when the app
        // takes a single directory and so trusts its admin already.
        "microsoft" => {
            let one_directory = options
                .get("tenant")
                .is_some_and(|tenant| !SHARED_TENANTS.contains(&tenant.as_str()));
            let vouched = from["tid"] == MICROSOFT_PERSONAL || yes(&from["xms_edov"]);
            (any(&["email"]), vouched || one_directory)
        }
        "notion" => (text(&from["person"]["email"]), false),
        "line" => (text(&id_token["email"]), false),
        "kakao" => (
            text(&account["email"]),
            yes(&account["is_email_valid"]) && yes(&account["is_email_verified"]),
        ),
        _ => {
            let trusted = provider.custom().is_some_and(|custom| custom.trust_email);
            (any(&["email"]), trusted || yes(&from["email_verified"]))
        }
    };
    let name = match id {
        "dropbox" => text(&from["name"]["display_name"]),
        "kakao" => text(&account["profile"]["nickname"]),
        _ => any(&[
            "global_name",
            "display_name",
            "name",
            "username",
            "login",
            "handle",
            "nickname",
            "preferred_username",
        ]),
    };
    let image_url = match id {
        "facebook" => text(&from["picture"]["data"]["url"]),
        "spotify" => text(&from["images"][0]["url"]),
        "kakao" => text(&account["profile"]["profile_image_url"]),
        "discord" => any(&["avatar"])
            .map(|avatar| format!("https://cdn.discordapp.com/avatars/{subject}/{avatar}.png")),
        "reddit" => any(&["icon_img"]).map(|url| url.replace("&amp;", "&")),
        _ => any(&[
            "picture",
            "avatar_url",
            "avatarUrl",
            "profile_image_url",
            "profile_photo_url",
            "profile_picture",
            "profile_image",
            "pic_url",
            "img_url",
        ]),
    }
    .filter(|url| url.starts_with("https://") && url.len() <= 2000);
    Ok(Profile {
        subject,
        email_verified: verified && email.is_some(),
        email,
        name: name.map(|name| name.chars().take(100).collect()),
        image_url,
    })
}

/// Microsoft tenants that stand for many directories.
const SHARED_TENANTS: [&str; 3] = ["common", "organizations", "consumers"];

/// Multivrs's own credentials for a provider, which only development
/// environments may use: people would see our name, not the app's.
pub fn shared<'a>(
    state: &'a State,
    environment: Environment,
    provider: &Provider,
) -> Option<&'a ProviderCredentials> {
    if environment != Environment::Development {
        return None;
    }
    match provider.id() {
        "google" => state.config.dev_google.as_ref(),
        "github" => state.config.dev_github.as_ref(),
        _ => None,
    }
}

/// What an app saved for its providers, without the secrets.
pub async fn saved(
    state: &State,
    app_id: &str,
) -> sqlx::Result<BTreeMap<String, (String, Options)>> {
    let rows: Vec<(String, String, sqlx::types::Json<Options>)> = sqlx::query_as(
        "SELECT provider, client_id, options FROM app_oauth_providers WHERE app_id = $1",
    )
    .bind(app_id)
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(provider, client_id, options)| (provider, (client_id, options.0)))
        .collect())
}

/// What a provider needs besides an id and a secret.
pub fn option_names(id: &str) -> &'static [&'static str] {
    match id {
        "apple" => &["team_id", "key_id"],
        "microsoft" => &["tenant"],
        _ => &[],
    }
}

/// New credentials. Without a secret the saved one stays.
pub struct Save<'a> {
    pub client_id: &'a str,
    pub client_secret: Option<&'a str>,
    pub options: Options,
}

/// Store credentials. The inner error is for whoever typed them.
pub async fn save_credentials(
    state: &State,
    app_id: &str,
    provider: &Provider,
    save: Save<'_>,
) -> anyhow::Result<Result<(), &'static str>> {
    let client_id = save.client_id.trim();
    let secret = save.client_secret.map(str::trim).filter(|s| !s.is_empty());
    if client_id.is_empty() {
        return Ok(Err("Enter the client ID."));
    }
    let id = provider.id();
    let options: Options = save
        .options
        .into_iter()
        .map(|(name, value)| (name, value.trim().to_string()))
        .filter(|(name, value)| option_names(id).contains(&name.as_str()) && !value.is_empty())
        .collect();
    // They end up in addresses and signatures.
    if options.values().any(|value| {
        value.len() > 100
            || !value
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    }) {
        return Ok(Err(
            "Those IDs can only have letters, numbers, dots and dashes.",
        ));
    }
    if id == "apple" {
        if options.len() != 2 {
            return Ok(Err("Enter Apple's team ID and key ID too."));
        }
        if secret.is_some_and(|key| apple_key(key).is_err()) {
            return Ok(Err(
                "That isn't Apple's private key. Paste everything in the .p8 file.",
            ));
        }
    }
    let options = sqlx::types::Json(options);
    let done = match secret {
        Some(secret) => {
            sqlx::query(
                "INSERT INTO app_oauth_providers (app_id, provider, client_id, options, client_secret_enc) VALUES ($1, $2, $3, $4, $5) \
                 ON CONFLICT (app_id, provider) DO UPDATE SET client_id = EXCLUDED.client_id, options = EXCLUDED.options, \
                 client_secret_enc = EXCLUDED.client_secret_enc",
            )
            .bind(app_id)
            .bind(id)
            .bind(client_id)
            .bind(options)
            .bind(crypto::encrypt(&state.config.encryption_key, secret.as_bytes())?)
            .execute(&state.db)
            .await?
        }
        None => {
            sqlx::query("UPDATE app_oauth_providers SET client_id = $3, options = $4 WHERE app_id = $1 AND provider = $2")
                .bind(app_id)
                .bind(id)
                .bind(client_id)
                .bind(options)
                .execute(&state.db)
                .await?
        }
    };
    Ok(if done.rows_affected() == 0 {
        Err("Enter the client secret.")
    } else {
        Ok(())
    })
}

/// The addresses an OpenID Connect provider publishes about itself.
pub struct Discovered {
    pub authorize_url: String,
    pub token_url: String,
    pub userinfo_url: String,
    /// It takes the client's credentials only in a header.
    pub basic_auth: bool,
}

pub async fn discover(state: &State, issuer: &str) -> anyhow::Result<Discovered> {
    let url = format!(
        "{}/.well-known/openid-configuration",
        issuer.trim_end_matches('/')
    );
    let found = read_json(state.outside.get(url).send().await?.error_for_status()?).await?;
    let address = |name: &str| {
        found[name]
            .as_str()
            .map(str::to_string)
            .with_context(|| format!("no {name}"))
    };
    let methods = found["token_endpoint_auth_methods_supported"].as_array();
    Ok(Discovered {
        authorize_url: address("authorization_endpoint")?,
        token_url: address("token_endpoint")?,
        userinfo_url: address("userinfo_endpoint")?,
        // Left out, the standard says "in a header".
        basic_auth: methods.is_none_or(|all| !all.iter().any(|m| m == "client_secret_post")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn who(id: &str, options: &[(&str, &str)], user: Value, token: Value) -> Profile {
        let options = options
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        read(&Provider::known(id).unwrap(), &options, &user, &token).unwrap()
    }

    fn id_token(claims: Value) -> Value {
        json!({ "id_token": format!("h.{}.s", URL_SAFE_NO_PAD.encode(claims.to_string())) })
    }

    #[test]
    fn every_provider_is_whole() {
        for spec in &SPECS {
            assert!(spec.authorize.starts_with("https://") && spec.token.starts_with("https://"));
            assert!(
                spec.ask == Ask::Token || spec.user.starts_with("https://"),
                "{}",
                spec.id
            );
            assert!(
                spec.id == "google" || spec.id == "github" || ICONS.contains_key(spec.id),
                "{}",
                spec.id
            );
            assert_eq!(SPECS.iter().filter(|other| other.id == spec.id).count(), 1);
        }
    }

    #[test]
    fn a_work_directory_cant_claim_any_address() {
        let work = |extra: Value| {
            let mut claims =
                json!({ "sub": "s", "tid": "some-directory", "email": "ceo@bank.com" });
            claims
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            id_token(claims)
        };
        assert!(!who("microsoft", &[], Value::Null, work(json!({}))).email_verified);
        assert!(
            !who(
                "microsoft",
                &[("tenant", "organizations")],
                Value::Null,
                work(json!({}))
            )
            .email_verified
        );
        assert!(
            who(
                "microsoft",
                &[],
                Value::Null,
                work(json!({ "xms_edov": true }))
            )
            .email_verified
        );
        assert!(
            who(
                "microsoft",
                &[],
                Value::Null,
                work(json!({ "tid": MICROSOFT_PERSONAL }))
            )
            .email_verified
        );
        assert!(
            who(
                "microsoft",
                &[("tenant", "acme.com")],
                Value::Null,
                work(json!({}))
            )
            .email_verified
        );
    }

    #[test]
    fn answers_are_read_wherever_they_keep_things() {
        let none = || Value::Null;
        let x = who(
            "x",
            &[],
            json!({ "data": { "id": "1", "name": "Pat", "username": "pat", "confirmed_email": "p@a.co" } }),
            none(),
        );
        assert_eq!(
            (x.subject.as_str(), x.email.as_deref(), x.email_verified),
            ("1", Some("p@a.co"), true)
        );
        let x = who(
            "x",
            &[],
            json!({ "data": { "id": "1", "name": "Pat" } }),
            none(),
        );
        assert_eq!((x.email, x.email_verified), (None, false));
        let tiktok = who(
            "tiktok",
            &[],
            json!({ "data": { "user": { "open_id": "o", "display_name": "Pat" } } }),
            none(),
        );
        assert_eq!(
            (tiktok.subject.as_str(), tiktok.name.as_deref()),
            ("o", Some("Pat"))
        );
        let kick = who(
            "kick",
            &[],
            json!({ "data": [{ "user_id": 7, "name": "pat", "email": "p@a.co" }] }),
            none(),
        );
        assert_eq!((kick.subject.as_str(), kick.email_verified), ("7", false));
        let kakao = who(
            "kakao",
            &[],
            json!({ "id": 9, "kakao_account": { "email": "p@a.co", "is_email_valid": true, "is_email_verified": true, "profile": { "nickname": "Pat" } } }),
            none(),
        );
        assert_eq!(
            (
                kakao.subject.as_str(),
                kakao.email_verified,
                kakao.name.as_deref()
            ),
            ("9", true, Some("Pat"))
        );
        let apple = who(
            "apple",
            &[],
            none(),
            id_token(json!({ "sub": "a", "email": "p@a.co", "email_verified": "true" })),
        );
        assert!(apple.email_verified);
        let discord = who(
            "discord",
            &[],
            json!({ "id": "5", "username": "pat", "global_name": "Pat", "avatar": "abc", "email": "p@a.co", "verified": false }),
            none(),
        );
        assert_eq!(
            discord.image_url.as_deref(),
            Some("https://cdn.discordapp.com/avatars/5/abc.png")
        );
        assert_eq!(
            (discord.name.as_deref(), discord.email_verified),
            (Some("Pat"), false)
        );
        let line = who(
            "line",
            &[],
            json!({ "sub": "l", "name": "Pat" }),
            id_token(json!({ "email": "p@a.co" })),
        );
        assert_eq!(
            (line.email.as_deref(), line.email_verified),
            (Some("p@a.co"), false)
        );
    }
}
