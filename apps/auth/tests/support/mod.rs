//! Test harness: the real service on a random port against real Postgres,
//! a stand-in for Google and GitHub, and an SMTP inbox that keeps every
//! message it is sent.

#![allow(dead_code)]

pub mod passkey;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, Query, State as AxState};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Redirect};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use multivrs_auth::config::{Config, EmailConfig, ProviderCredentials};
use multivrs_auth::crypto;
use reqwest::redirect::Policy;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

pub const ADMIN_TOKEN: &str = "test-admin-token-0123456789abcdefghijklmnop";
pub const PROXY_SECRET: &str = "test-edge-secret-0123456789-abcdefghij";
pub const REDIRECT: &str = "http://localhost:3000/callback";
pub const DEV_SECRET: &str = "dev-secret";

pub struct Harness {
    pub port: u16,
    pub addr: SocketAddr,
    pub inbox: Inbox,
    pub fake: FakeProvider,
    pub admin: reqwest::Client,
    pub db: sqlx::PgPool,
}

pub struct TestApp {
    pub id: String,
    pub slug: String,
    pub publishable_key: String,
    pub secret_key: String,
    pub origin: String,
}

impl Harness {
    pub async fn start() -> Self {
        let database_url = std::env::var("AUTH_TEST_DATABASE_URL")
            .expect("AUTH_TEST_DATABASE_URL is not set: run scripts/test-auth.sh");
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let inbox = Inbox::start().await;
        let fake = FakeProvider::start().await;
        let dev = ProviderCredentials {
            client_id: "dev-client".into(),
            client_secret: DEV_SECRET.into(),
        };
        let config = Config {
            database_url,
            listen: addr,
            base_domain: "auth.localhost".into(),
            old_base_domains: vec!["old-auth.localhost".into()],
            public_scheme: "http".into(),
            public_port: Some(addr.port()),
            proxy_secret: PROXY_SECRET.into(),
            cookie_secure: false,
            client_ip_header: Some("x-forwarded-for".into()),
            code_secret: vec![7; 32],
            encryption_key: [9; 32],
            admin_token: ADMIN_TOKEN.into(),
            email: EmailConfig {
                transport: format!("smtp://127.0.0.1:{}", inbox.port),
                from: "Demo <auth@example.test>".into(),
            },
            leaked_password_check: true,
            leaked_password_url: format!("http://{}/range", fake.addr),
            dns_url: format!("http://{}/dns", fake.addr),
            dev_google: Some(dev.clone()),
            dev_github: Some(dev),
            shared_origin: format!("http://auth.localhost:{}", addr.port()),
            test_providers: Some(format!("http://{}", fake.addr)),
            allow_local_urls: true,
        };
        let state = multivrs_auth::build_state(config)
            .await
            .expect("start auth service");
        let db = state.db.clone();
        tokio::spawn(multivrs_auth::serve(state, listener));
        Self {
            port: addr.port(),
            addr,
            inbox,
            fake,
            admin: reqwest::Client::new(),
            db,
        }
    }

    pub async fn create_app(&self, settings: Value) -> TestApp {
        let slug = format!("t{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        let response = self
            .admin
            .post(format!("http://{}/admin/apps", self.addr))
            .bearer_auth(ADMIN_TOKEN)
            .json(&json!({ "name": "Demo", "slug": slug, "owner_account": "acct_test" }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 201, "create app");
        let body: Value = response.json().await.unwrap();
        let app = self.test_app(&body);
        // Google and GitHub need the app's own credentials in production.
        for provider in ["google", "github"] {
            let saved = self
                .call_admin(
                    reqwest::Method::PUT,
                    &format!("/apps/{}/providers/{provider}", app.id),
                    Some(json!({ "client_id": "own-client", "client_secret": DEV_SECRET })),
                )
                .await;
            assert_eq!(saved.0, 204);
        }
        self.put_settings(&app, settings).await;
        app
    }

    /// One environment, from what creating it returned.
    pub fn test_app(&self, made: &Value) -> TestApp {
        let text = |value: &Value| value.as_str().unwrap().to_string();
        TestApp {
            id: text(&made["client_id"]),
            slug: text(&made["app"]["slug"]),
            publishable_key: text(&made["publishable_key"]),
            secret_key: text(&made["secret_key"]),
            origin: text(&made["issuer"]),
        }
    }

    pub async fn put_settings(&self, app: &TestApp, settings: Value) {
        let response = self
            .admin
            .put(format!(
                "http://{}/admin/apps/{}/settings",
                self.addr, app.id
            ))
            .bearer_auth(ADMIN_TOKEN)
            .json(&settings)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{}", response.text().await.unwrap());
    }

    /// A browser for one app: its own cookie jar, redirects followed by hand.
    pub fn browser(&self, app: &TestApp) -> Browser {
        let client = reqwest::Client::builder()
            .cookie_store(true)
            .redirect(Policy::none())
            .resolve(&format!("{}.auth.localhost", app.slug), self.addr)
            .resolve("auth.localhost", self.addr)
            .resolve(&format!("{}.old-auth.localhost", app.slug), self.addr)
            .resolve(
                url::Url::parse(&app.origin).unwrap().host_str().unwrap(),
                self.addr,
            )
            .build()
            .unwrap();
        Browser {
            client,
            origin: app.origin.clone(),
        }
    }
}

/// What an authenticator app does with the key it's given.
pub fn decode_base32(text: &str) -> Vec<u8> {
    let (mut bits, mut held, mut out) = (0u32, 0, Vec::new());
    for c in text.bytes() {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            _ => c - b'2' + 26,
        };
        bits = (bits << 5) | u32::from(value);
        held += 5;
        if held >= 8 {
            held -= 8;
            out.push((bits >> held) as u8);
        }
    }
    out
}

pub fn default_settings() -> Value {
    json!({
        "methods": { "password": true, "email_code": true, "google": true, "github": true },
        "allowed_redirect_urls": [REDIRECT],
    })
}

pub struct Browser {
    pub client: reqwest::Client,
    pub origin: String,
}

#[derive(Debug)]
pub struct Page {
    pub status: u16,
    pub url: String,
    pub body: String,
}

impl Page {
    pub fn csrf(&self) -> String {
        let marker = "name=\"csrf\" value=\"";
        let start = self
            .body
            .find(marker)
            .unwrap_or_else(|| panic!("no csrf field on {}", self.url))
            + marker.len();
        let end = self.body[start..].find('"').unwrap();
        self.body[start..start + end].to_string()
    }

    pub fn path(&self) -> String {
        let url = url::Url::parse(&self.url).unwrap();
        url.path().to_string()
    }

    pub fn query(&self, key: &str) -> Option<String> {
        let url = url::Url::parse(&self.url).unwrap();
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    }
}

impl Browser {
    fn absolute(&self, path: &str) -> String {
        if path.starts_with("http") {
            path.to_string()
        } else {
            format!("{}{path}", self.origin)
        }
    }

    pub async fn get(&self, path: &str) -> Page {
        let response = self.client.get(self.absolute(path)).send().await.unwrap();
        self.follow(response).await
    }

    pub async fn post(&self, path: &str, form: &[(&str, &str)]) -> Page {
        let response = self
            .client
            .post(self.absolute(path))
            .form(form)
            .send()
            .await
            .unwrap();
        self.follow(response).await
    }

    /// Follow redirects, stopping at the app's own callback (nothing listens there).
    async fn follow(&self, mut response: reqwest::Response) -> Page {
        for _ in 0..12 {
            if !response.status().is_redirection() {
                break;
            }
            let location = response.headers()["location"].to_str().unwrap().to_string();
            let next = response.url().join(&location).unwrap();
            if next.as_str().starts_with("http://localhost:3000") {
                return Page {
                    status: response.status().as_u16(),
                    url: next.to_string(),
                    body: String::new(),
                };
            }
            response = self.client.get(next).send().await.unwrap();
        }
        Page {
            status: response.status().as_u16(),
            url: response.url().to_string(),
            body: response.text().await.unwrap(),
        }
    }

    /// What the page script does: JSON there and back.
    pub async fn post_json(&self, path: &str, body: &Value) -> (u16, Value) {
        let response = self
            .client
            .post(self.absolute(path))
            .json(body)
            .send()
            .await
            .unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    pub async fn sign_up(&self, email: &str, password: &str) -> Page {
        let page = self.get("/sign-up").await;
        self.post(
            "/sign-up",
            &[
                ("csrf", &page.csrf()),
                ("return_to", "/account"),
                ("email", email),
                ("password", password),
                ("name", "Pat"),
            ],
        )
        .await
    }

    pub async fn sign_in(&self, email: &str, password: &str) -> Page {
        let page = self.get("/sign-in?fresh=1").await;
        self.post(
            "/sign-in",
            &[
                ("csrf", &page.csrf()),
                ("return_to", "/account"),
                ("email", email),
                ("password", password),
            ],
        )
        .await
    }

    /// Sign up with a password and verify the address with the emailed code.
    pub async fn register(&self, inbox: &Inbox, email: &str, password: &str) -> Page {
        let page = self.sign_up(email, password).await;
        assert_eq!(
            page.path(),
            "/verify-email",
            "sign-up should ask for a code: {}",
            page.body
        );
        let code = inbox.code(email, "verification").await;
        let page = self
            .post(
                "/verify-email",
                &[
                    ("csrf", &page.csrf()),
                    ("email", email),
                    ("code", &code),
                    ("return_to", "/account"),
                ],
            )
            .await;
        assert_eq!(
            page.path(),
            "/account",
            "verification should sign in: {}",
            page.body
        );
        page
    }

    pub async fn sign_in_with_code(&self, inbox: &Inbox, email: &str) -> Page {
        let page = self.get("/sign-in?fresh=1").await;
        let page = self
            .post(
                "/sign-in/code",
                &[
                    ("csrf", &page.csrf()),
                    ("return_to", "/account"),
                    ("email", email),
                ],
            )
            .await;
        if page.path() != "/sign-in/code" {
            return page;
        }
        let code = inbox.code(email, "sign-in").await;
        self.post(
            "/sign-in/code/verify",
            &[
                ("csrf", &page.csrf()),
                ("email", email),
                ("code", &code),
                ("return_to", "/account"),
            ],
        )
        .await
    }
}

// ------------------------------------------------------------ SMTP inbox

#[derive(Clone, Debug)]
pub struct Mail {
    pub to: Vec<String>,
    pub data: String,
}

impl Mail {
    pub fn subject(&self) -> String {
        self.data
            .lines()
            .find_map(|line| line.strip_prefix("Subject: "))
            .unwrap_or_default()
            .to_string()
    }
}

#[derive(Clone)]
pub struct Inbox {
    pub port: u16,
    pub mail: Arc<Mutex<Vec<Mail>>>,
}

impl Inbox {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mail = Arc::new(Mutex::new(Vec::new()));
        let store = mail.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                tokio::spawn(smtp_session(stream, store.clone()));
            }
        });
        Self { port, mail }
    }

    pub fn to(&self, address: &str) -> Vec<Mail> {
        self.mail
            .lock()
            .unwrap()
            .iter()
            .filter(|m| m.to.iter().any(|t| t == address))
            .cloned()
            .collect()
    }

    /// The newest code sent to an address whose subject mentions `kind`.
    pub async fn code(&self, address: &str, kind: &str) -> String {
        for _ in 0..100 {
            if let Some(mail) = self
                .to(address)
                .into_iter()
                .rev()
                .find(|m| m.subject().contains(kind))
            {
                return mail.subject().chars().take(6).collect();
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        panic!("no {kind} email reached {address}");
    }
}

impl Inbox {
    /// The newest emailed link to an address, as a path on the app's domain.
    pub async fn link(&self, address: &str) -> String {
        for _ in 0..100 {
            let newest = self.to(address).into_iter().next_back();
            if let Some(mail) = newest {
                // Undo the line wrapping mail adds to long lines.
                let text = mail.data.replace("=\r\n", "").replace("=3D", "=");
                if let Some(at) = text.find("/sign-in/link?token=") {
                    return text[at..]
                        .chars()
                        .take_while(|c| c.is_ascii_alphanumeric() || "/-_?=".contains(*c))
                        .collect();
                }
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        panic!("no link reached {address}");
    }
}

async fn smtp_session(stream: tokio::net::TcpStream, store: Arc<Mutex<Vec<Mail>>>) {
    let (read, mut write) = stream.into_split();
    let mut lines = BufReader::new(read);
    let _ = write.write_all(b"220 inbox ESMTP\r\n").await;
    let mut to = Vec::new();
    loop {
        let mut line = String::new();
        if lines.read_line(&mut line).await.unwrap_or(0) == 0 {
            return;
        }
        let command = line.to_ascii_uppercase();
        let reply: &[u8] = if command.starts_with("EHLO") {
            b"250-inbox\r\n250 8BITMIME\r\n"
        } else if command.starts_with("RCPT") {
            if let (Some(start), Some(end)) = (line.find('<'), line.find('>')) {
                to.push(line[start + 1..end].to_string());
            }
            b"250 OK\r\n"
        } else if command.starts_with("DATA") {
            let _ = write.write_all(b"354 go ahead\r\n").await;
            let mut data = String::new();
            loop {
                let mut part = String::new();
                if lines.read_line(&mut part).await.unwrap_or(0) == 0 {
                    return;
                }
                if part == ".\r\n" {
                    break;
                }
                data.push_str(&part);
            }
            store.lock().unwrap().push(Mail {
                to: std::mem::take(&mut to),
                data,
            });
            b"250 queued\r\n"
        } else if command.starts_with("QUIT") {
            let _ = write.write_all(b"221 bye\r\n").await;
            return;
        } else {
            b"250 OK\r\n"
        };
        let _ = write.write_all(reply).await;
    }
}

// ------------------------------------------------ Google and GitHub stand-in

#[derive(Clone, Default)]
pub struct FakeProvider {
    pub addr: String,
    /// The profile the next sign-in returns, per provider.
    pub next: Arc<Mutex<HashMap<String, Value>>>,
    codes: Arc<Mutex<HashMap<String, (String, Value)>>>,
    tokens: Arc<Mutex<HashMap<String, Value>>>,
}

#[derive(serde::Deserialize)]
struct AuthorizeQuery {
    redirect_uri: String,
    state: String,
    /// Some providers take none.
    #[serde(default)]
    code_challenge: String,
}

#[derive(serde::Deserialize)]
struct TokenForm {
    code: String,
    #[serde(default)]
    code_verifier: String,
    client_secret: Option<String>,
}

impl FakeProvider {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let fake = Self {
            addr: listener.local_addr().unwrap().to_string(),
            ..Self::default()
        };
        let router = Router::new()
            .route("/{provider}/authorize", get(fake_authorize))
            .route("/{provider}/token", post(fake_token))
            .route(
                "/{provider}/userinfo",
                get(fake_userinfo).post(fake_userinfo),
            )
            .route("/github/api/user", get(fake_github_user))
            .route("/github/api/user/emails", get(fake_github_emails))
            .route("/google/certs", get(fake_google_certs))
            .route("/range/{prefix}", get(fake_range))
            .route("/dns", get(fake_dns))
            .with_state(fake.clone());
        tokio::spawn(async move { axum::serve(listener, router).await });
        fake
    }

    pub fn set_next(&self, provider: &str, profile: Value) {
        self.next.lock().unwrap().insert(provider.into(), profile);
    }
}

/// Answers with whatever TXT record a test set for that name.
async fn fake_dns(
    AxState(fake): AxState<FakeProvider>,
    Query(asked): Query<HashMap<String, String>>,
) -> Json<Value> {
    let next = fake.next.lock().unwrap();
    let answer: Vec<Value> = next
        .get(&format!("dns:{}", asked["name"]))
        .map(|value| json!({ "type": 16, "data": format!("\"{}\"", value.as_str().unwrap()) }))
        .into_iter()
        .collect();
    Json(json!({ "Status": 0, "Answer": answer }))
}

async fn fake_authorize(
    AxState(fake): AxState<FakeProvider>,
    Path(provider): Path<String>,
    Query(query): Query<AuthorizeQuery>,
) -> impl IntoResponse {
    let profile = fake
        .next
        .lock()
        .unwrap()
        .get(&provider)
        .cloned()
        .expect("set_next first");
    let code = crypto::random_token(16);
    fake.codes
        .lock()
        .unwrap()
        .insert(code.clone(), (query.code_challenge, profile));
    Redirect::to(&format!(
        "{}?code={code}&state={}",
        query.redirect_uri, query.state
    ))
}

async fn fake_token(
    AxState(fake): AxState<FakeProvider>,
    headers: HeaderMap,
    Form(form): Form<TokenForm>,
) -> Json<Value> {
    let Some((challenge, profile)) = fake.codes.lock().unwrap().remove(&form.code) else {
        return Json(json!({ "error": "bad_verification_code" }));
    };
    // The secret comes in the form or, for some providers, in a header.
    let basic = STANDARD.encode(format!("own-client:{DEV_SECRET}"));
    let known = match form.client_secret {
        Some(secret) => secret == DEV_SECRET,
        None => headers["authorization"] == format!("Basic {basic}"),
    };
    let proved = challenge.is_empty() || crypto::pkce_challenge(&form.code_verifier) == challenge;
    if !known || !proved {
        return Json(json!({ "error": "invalid_grant" }));
    }
    let token = crypto::random_token(16);
    // What a provider says in the token itself, unsigned: the service trusts
    // it for having come straight from here.
    let id_token = format!("h.{}.s", URL_SAFE_NO_PAD.encode(profile.to_string()));
    fake.tokens.lock().unwrap().insert(token.clone(), profile);
    Json(json!({ "access_token": token, "token_type": "bearer", "id_token": id_token }))
}

fn profile_for(fake: &FakeProvider, headers: &HeaderMap) -> Value {
    let token = headers["authorization"]
        .to_str()
        .unwrap()
        .trim_start_matches("Bearer ")
        .to_string();
    fake.tokens
        .lock()
        .unwrap()
        .get(&token)
        .cloned()
        .expect("known token")
}

async fn fake_userinfo(AxState(fake): AxState<FakeProvider>, headers: HeaderMap) -> Json<Value> {
    Json(profile_for(&fake, &headers))
}

async fn fake_github_user(AxState(fake): AxState<FakeProvider>, headers: HeaderMap) -> Json<Value> {
    Json(profile_for(&fake, &headers)["user"].clone())
}

async fn fake_github_emails(
    AxState(fake): AxState<FakeProvider>,
    headers: HeaderMap,
) -> Json<Value> {
    Json(profile_for(&fake, &headers)["emails"].clone())
}

/// Breach range lookup: knows only that "password" has leaked.
/// Google's public keys: whatever a test put there.
async fn fake_google_certs(AxState(fake): AxState<FakeProvider>) -> Json<Value> {
    let kept = fake.next.lock().unwrap().get("google-certs").cloned();
    Json(kept.unwrap_or_else(|| json!({ "keys": [] })))
}

async fn fake_range(Path(prefix): Path<String>) -> String {
    if prefix == "5BAA6" {
        "1E4C9B93F3F0682250B6CF8331B7EE68FD8:3861493\r\n00000000000000000000000000000000000:0\r\n"
            .into()
    } else {
        "00000000000000000000000000000000000:0\r\n".into()
    }
}

impl Harness {
    /// Call the admin API as the dashboard does; returns the status and body.
    pub async fn call_admin(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> (u16, Value) {
        let mut request = self
            .admin
            .request(method, format!("http://{}/admin{path}", self.addr))
            .bearer_auth(ADMIN_TOKEN)
            .header("x-multivrs-actor", "person_1");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }
}
