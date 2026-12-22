//! The account page as an API, for the app's own `<UserProfile />`.

mod support;

use multivrs_auth::second_factor::{STEP_SECONDS, code_at};
use reqwest::Method;
use serde_json::{Value, json};
use support::{Harness, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn address(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..10];
    format!("{tag}{unique}@example.com")
}

struct Me<'a> {
    h: &'a Harness,
    app: &'a TestApp,
    token: String,
}

impl Me<'_> {
    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> (u16, Value) {
        let client = self.h.browser(self.app).client;
        let mut request = client
            .request(method, format!("{}/v1/me{path}", self.app.origin))
            .bearer_auth(&self.token);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    async fn get(&self) -> Value {
        let (status, body) = self.call(Method::GET, "", None).await;
        assert_eq!(status, 200, "{body}");
        body
    }

    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        self.call(Method::POST, path, Some(body)).await
    }
}

/// Sign in from the app's own form, for tokens.
async fn sign_in<'a>(h: &'a Harness, app: &'a TestApp, email: &str) -> Me<'a> {
    let response = h
        .browser(app)
        .client
        .post(format!("{}/v1/flow/password", app.origin))
        .bearer_auth(&app.secret_key)
        .json(&json!({ "identifier": email, "password": PASSWORD }))
        .send()
        .await
        .unwrap();
    let body: Value = response.json().await.unwrap();
    let token = body["access_token"].as_str().expect("signed in").into();
    Me { h, app, token }
}

async fn make_old(h: &Harness, app: &TestApp) {
    sqlx::query("UPDATE sessions SET created_at = now() - interval '1 hour' WHERE app_id = $1")
        .bind(&app.id)
        .execute(&h.db)
        .await
        .unwrap();
}

#[tokio::test]
async fn people_change_their_details_from_inside_the_app() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let me = sign_in(&h, &app, &pat).await;

    let found = me.get().await;
    assert_eq!(
        (&found["user"]["email"], &found["user"]["name"]),
        (&json!(pat), &json!("Pat"))
    );
    assert_eq!(
        (&found["proof"], &found["password"]["set"]),
        (&json!("none"), &json!(true))
    );
    let sessions = found["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions.iter().filter(|s| s["current"] == true).count(), 1);

    let picture = json!({ "image_url": "https://example.com/pat.png" });
    assert_eq!(me.post("/profile", picture).await.0, 200);
    assert_eq!(
        me.post("/profile", json!({ "name": "Patricia" })).await.0,
        200
    );
    let user = &me.get().await["user"];
    assert_eq!(user["name"], "Patricia");
    assert_eq!(
        user["image_url"], "https://example.com/pat.png",
        "left alone"
    );

    // Someone who only has the token can't take the account over.
    make_old(&h, &app).await;
    assert_eq!(me.get().await["proof"], "password");
    let new = address("new");
    let (status, _) = me.post("/email", json!({ "email": new })).await;
    assert_eq!(status, 400);
    assert_eq!(me.post("/two-factor/start", json!({})).await.0, 400);
    let (status, body) = me.post("/delete", json!({ "confirm": "delete" })).await;
    assert_eq!(status, 400, "{body}");
    let asked = json!({ "provider": "github", "return_to": "http://localhost:3000/me" });
    assert_eq!(me.post("/connect", asked).await.0, 400);

    let ask = json!({ "email": new, "current_password": PASSWORD });
    assert_eq!(me.post("/email", ask).await.0, 200);
    let code = h.inbox.code(&new, "").await;
    let (status, body) = me
        .post("/email/verify", json!({ "email": new, "code": code }))
        .await;
    assert_eq!(status, 200, "{body}");
    let found = me.get().await;
    assert_eq!(found["user"]["email"], json!(new));
    assert_eq!(found["sessions"].as_array().unwrap().len(), 1);

    let gone = json!({ "confirm": "delete", "current_password": PASSWORD });
    assert_eq!(me.post("/delete", gone).await.0, 200);
    assert_eq!(me.call(Method::GET, "", None).await.0, 401);
}

#[tokio::test]
async fn two_factor_is_set_up_from_inside_the_app() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let me = sign_in(&h, &app, &pat).await;
    let (status, started) = me.post("/two-factor/start", json!({})).await;
    assert_eq!(status, 200, "{started}");
    assert!(started["qr_svg"].as_str().unwrap().starts_with("<svg"));
    let secret = support::decode_base32(started["secret"].as_str().unwrap());
    assert_eq!(
        me.post("/two-factor/confirm", json!({ "code": "000" }))
            .await
            .0,
        400
    );
    let code = code_at(&secret, chrono::Utc::now().timestamp() / STEP_SECONDS);
    let (status, body) = me
        .post("/two-factor/confirm", json!({ "code": code }))
        .await;
    assert_eq!(status, 200, "{body}");
    assert!(body["backup_codes"].as_array().unwrap().len() >= 8);
    assert_eq!(me.get().await["two_factor"]["on"], true);
    assert_eq!(me.post("/two-factor/off", json!({})).await.0, 200);
    assert_eq!(me.get().await["two_factor"]["on"], false);
}

#[tokio::test]
async fn a_provider_is_connected_after_saying_whose_account_it_is_for() {
    let h = Harness::start().await;
    let mut settings = default_settings();
    settings["methods"]["github"] = json!(true);
    let app = h.create_app(settings).await;
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let me = sign_in(&h, &app, &pat).await;
    let away = json!({ "provider": "github", "return_to": "https://evil.example/" });
    assert_eq!(me.post("/connect", away).await.0, 400);
    let site = url::Url::parse(support::REDIRECT).unwrap();
    let back = format!("{}/settings", site.origin().ascii_serialization());
    let asked = json!({ "provider": "github", "return_to": back });
    let (status, body) = me.post("/connect", asked).await;
    assert_eq!(status, 200, "{body}");
    let path = body["url"].as_str().unwrap();
    let path = path.strip_prefix(&*app.origin).unwrap();
    let browser = h.browser(&app);
    let page = browser.get(path).await;
    assert!(page.body.contains(&pat), "{}", page.body);
    assert!(me.get().await["connected"].as_array().unwrap().is_empty());

    let id = uuid::Uuid::new_v4().as_u128() as u32;
    h.fake.set_next(
        "github",
        json!({
            "user": { "id": id, "login": "pat" },
            "emails": [{ "email": address("gh"), "primary": true, "verified": true }],
        }),
    );
    let token = path.split("token=").nth(1).unwrap();
    let form = [("csrf", &*page.csrf()), ("token", token)];
    let page = browser.post("/account/connect", &form).await;
    assert!(page.url.starts_with(&back), "{} {}", page.url, page.body);
    assert!(page.query("connect_notice").is_some(), "{}", page.url);
    let connected = &me.get().await["connected"];
    assert_eq!(connected[0]["provider"], "github");
    let path = format!(
        "/identities/{}/remove",
        connected[0]["id"].as_str().unwrap()
    );
    assert_eq!(me.post(&path, json!({})).await.0, 200);
}

#[tokio::test]
async fn a_browser_may_ask_from_the_apps_own_site_only() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let client = h.browser(&app).client;
    for (path, asking) in [("", "GET"), ("/profile", "POST")] {
        for (origin, allowed) in [
            ("http://localhost:3000", true),
            ("https://evil.example", false),
        ] {
            let response = client
                .request(Method::OPTIONS, format!("{}/v1/me{path}", app.origin))
                .header("origin", origin)
                .header("access-control-request-method", asking)
                .header("access-control-request-headers", "authorization")
                .send()
                .await
                .unwrap();
            let answer = response.headers().get("access-control-allow-origin");
            assert_eq!(
                answer.map(|value| value.to_str().unwrap()),
                allowed.then_some(origin),
                "{path} from {origin}"
            );
        }
    }
}
