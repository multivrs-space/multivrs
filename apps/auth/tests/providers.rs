//! Providers beyond Google and GitHub, and ones a developer describes.

mod support;

use p256::ecdsa::SigningKey;
use p256::pkcs8::{EncodePrivateKey, LineEnding};
use reqwest::Method;
use serde_json::{Value, json};
use support::{Browser, DEV_SECRET, Harness, Page, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn unique(tag: &str) -> String {
    format!("{tag}{}", &uuid::Uuid::new_v4().simple().to_string()[..10])
}

fn address(tag: &str) -> String {
    format!("{}@example.com", unique(tag))
}

async fn save(h: &Harness, app: &TestApp, provider: &str, more: Value) -> (u16, Value) {
    let mut body = json!({ "client_id": "own-client", "client_secret": DEV_SECRET });
    body.as_object_mut()
        .unwrap()
        .extend(more.as_object().unwrap().clone());
    let path = format!("/apps/{}/providers/{provider}", app.id);
    h.call_admin(Method::PUT, &path, Some(body)).await
}

async fn turn_on(h: &Harness, app: &TestApp, methods: Value) -> (u16, Value) {
    let path = format!("/apps/{}/settings", app.id);
    let body = Some(json!({ "methods": methods }));
    h.call_admin(Method::PATCH, &path, body).await
}

/// Prove an address on the page that asks for one.
async fn prove(h: &Harness, browser: &Browser, page: &Page, email: &str) -> Page {
    assert_eq!(page.path(), "/sign-in/email", "{}", page.body);
    let form = [("csrf", &*page.csrf()), ("email", email)];
    let page = browser.post("/sign-in/email", &form).await;
    assert_eq!(page.path(), "/sign-in/email/code", "{}", page.body);
    let wrong = [
        ("csrf", &*page.csrf()),
        ("email", email),
        ("code", "000000"),
    ];
    let refused = browser.post("/sign-in/email/code", &wrong).await;
    assert_eq!(refused.path(), "/sign-in/email/code");
    let code = h.inbox.code(email, "verification").await;
    let form = [("csrf", &*page.csrf()), ("email", email), ("code", &code)];
    browser.post("/sign-in/email/code", &form).await
}

#[tokio::test]
async fn an_unproved_address_takes_a_code_before_it_joins_anything() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    assert_eq!(save(&h, &app, "tiktok", json!({})).await.0, 204);
    let (status, body) = turn_on(&h, &app, json!({ "social": ["tiktok"] })).await;
    assert_eq!(status, 200, "{body}");

    // TikTok gives no address, so someone new types one.
    let person = |id: &str| json!({ "data": { "user": { "open_id": id, "display_name": "Pat" } } });
    let (id, pat) = (unique("tt"), address("pat"));
    h.fake.set_next("tiktok", person(&id));
    let start = "/oauth/tiktok/start?return_to=/account";
    let browser = h.browser(&app);
    let page = browser.get(start).await;
    let page = prove(&h, &browser, &page, &pat).await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    assert!(page.body.contains(&pat) && page.body.contains("TikTok"));
    // The proof is spent.
    assert_eq!(browser.get("/sign-in/email").await.path(), "/account");

    // Next time TikTok alone is enough.
    let page = h.browser(&app).get(start).await;
    assert_eq!(page.path(), "/account", "{}", page.body);

    // Typing someone else's address gets nowhere without their code.
    let victim = address("victim");
    h.browser(&app).register(&h.inbox, &victim, PASSWORD).await;
    h.fake.set_next("tiktok", person(&unique("tt")));
    let attacker = h.browser(&app);
    let page = attacker.get(start).await;
    let form = [("csrf", &*page.csrf()), ("email", &*victim)];
    let page = attacker.post("/sign-in/email", &form).await;
    let guess = [
        ("csrf", &*page.csrf()),
        ("email", &*victim),
        ("code", "123456"),
    ];
    let page = attacker.post("/sign-in/email/code", &guess).await;
    assert_eq!(page.path(), "/sign-in/email/code");
    assert_eq!(attacker.get("/account").await.path(), "/sign-in");
}

#[tokio::test]
async fn apple_posts_back_and_says_the_name_once() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    // Its key has to be a real one, with the ids that go with it.
    let (status, body) = save(&h, &app, "apple", json!({})).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (400, &json!("invalid_credentials"))
    );
    let options = json!({ "options": { "team_id": "TEAM123456", "key_id": "KEY1234567" } });
    let (status, body) = save(&h, &app, "apple", options).await;
    assert_eq!(status, 400, "{body}");
    let key = SigningKey::random(&mut rand::rngs::OsRng)
        .to_pkcs8_pem(LineEnding::LF)
        .unwrap();
    let options = json!({
        "client_secret": key.as_str(),
        "options": { "team_id": "TEAM123456", "key_id": "KEY1234567" },
    });
    let (status, body) = save(&h, &app, "apple", options).await;
    assert_eq!(status, 204, "{body}");
    turn_on(&h, &app, json!({ "social": ["apple"] })).await;

    // The post arrives without our cookies, so it comes round again as a visit.
    let browser = h.browser(&app);
    let started = browser
        .client
        .get(format!("{}/oauth/apple/start", app.origin))
        .send()
        .await
        .unwrap();
    let to = url::Url::parse(started.headers()["location"].to_str().unwrap()).unwrap();
    let sent = |name: &str| {
        to.query_pairs()
            .find(|(k, _)| k == name)
            .unwrap()
            .1
            .to_string()
    };
    assert_eq!(sent("response_mode"), "form_post");
    let state = sent("state");
    let posted = h
        .browser(&app)
        .client
        .post(format!("{}/oauth/apple/callback", app.origin))
        .form(&[
            ("state", &*state),
            ("code", "the-code"),
            ("user", r#"{"name":{"firstName":"Pat","lastName":"Jones"}}"#),
        ])
        .send()
        .await
        .unwrap();
    assert_eq!(posted.status(), 303);
    let to = posted.headers()["location"].to_str().unwrap();
    assert!(
        to.starts_with("/oauth/apple/callback?") && to.contains("code=the-code"),
        "{to}"
    );
    let kept: Option<String> =
        sqlx::query_scalar("SELECT name FROM oauth_states WHERE app_id = $1")
            .bind(&app.id)
            .fetch_one(&h.db)
            .await
            .unwrap();
    assert_eq!(kept.as_deref(), Some("Pat Jones"));
}

#[tokio::test]
async fn a_provider_of_the_developers_own() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let base = format!("http://{}/acme", h.fake.addr);
    let custom = |trust: bool| {
        json!({ "custom": {
            "name": "Acme ID",
            "authorize_url": format!("{base}/authorize"),
            "token_url": format!("{base}/token"),
            "userinfo_url": format!("{base}/userinfo"),
            "scopes": "openid email",
            "basic_auth": true,
            "trust_email": trust,
        }})
    };
    // Its id says it's the developer's, so it never meets one of ours.
    let (status, body) = save(&h, &app, "acme", custom(false)).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (400, &json!("invalid_provider"))
    );
    let (status, body) = save(&h, &app, "custom_acme", custom(false)).await;
    assert_eq!(status, 204, "{body}");
    turn_on(
        &h,
        &app,
        json!({ "google": true, "social": ["custom_acme"] }),
    )
    .await;

    let page = h.browser(&app).get("/sign-in").await;
    assert!(page.body.contains("Acme ID") && page.body.contains("/oauth/custom_acme/start"));
    let options: Value = h
        .browser(&app)
        .client
        .get(format!("{}/v1/flow/options", app.origin))
        .header("origin", "http://localhost:3000")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        options["providers"],
        json!(["google", "github", "custom_acme"])
    );
    assert_eq!(options["provider_buttons"][2]["label"], "Acme ID");

    // Its word on addresses counts only once the developer says so.
    let sam = address("sam");
    h.fake
        .set_next("acme", json!({ "sub": unique("a"), "email": sam }));
    let start = "/oauth/custom_acme/start?return_to=/account";
    assert_eq!(h.browser(&app).get(start).await.path(), "/sign-in/email");
    let (status, body) = save(&h, &app, "custom_acme", custom(true)).await;
    assert_eq!(status, 204, "{body}");
    let page = h.browser(&app).get(start).await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    assert!(page.body.contains(&sam) && page.body.contains("Acme ID"));

    // Taken away, its button goes too, and the account stays.
    let path = format!("/apps/{}/providers/custom_acme", app.id);
    assert_eq!(h.call_admin(Method::DELETE, &path, None).await.0, 204);
    let page = h.browser(&app).get("/sign-in").await;
    assert!(!page.body.contains("Acme ID"));
}

#[tokio::test]
async fn a_provider_without_credentials_stays_off() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (status, body) = turn_on(&h, &app, json!({ "social": ["discord"] })).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (400, &json!("provider_not_set_up"))
    );
    // One nobody knows is dropped, not kept for later.
    let (status, body) = turn_on(&h, &app, json!({ "social": ["nonsense"] })).await;
    assert_eq!(status, 200, "{body}");
    let path = format!("/apps/{}", app.id);
    let (_, found) = h.call_admin(Method::GET, &path, None).await;
    assert_eq!(found["app"]["settings"]["methods"]["social"], json!([]));
    assert_eq!(found["providers"]["microsoft"]["needs"], json!(["tenant"]));
    assert_eq!(found["providers"]["discord"]["source"], "none");
}
