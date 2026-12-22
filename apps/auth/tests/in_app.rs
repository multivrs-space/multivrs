//! Every step of signing in, finished on the app's own pages: after a
//! provider, setting up two-factor, links in emails, and connecting accounts.

mod support;

use multivrs_auth::crypto;
use multivrs_auth::second_factor::{STEP_SECONDS, code_at};
use reqwest::Method;
use serde_json::{Value, json};
use support::{DEV_SECRET, Harness, Page, REDIRECT, TestApp, decode_base32, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";
const VERIFIER: &str = "a-verifier-only-the-app-knows-0123456789-abcdefgh";
const PAGE: &str = "https://acme.example/sign-in";

fn unique(tag: &str) -> String {
    format!("{tag}{}", &uuid::Uuid::new_v4().simple().to_string()[..10])
}

fn address(tag: &str) -> String {
    format!("{}@example.com", unique(tag))
}

async fn change(h: &Harness, app: &TestApp, settings: Value) {
    let path = format!("/apps/{}/settings", app.id);
    let (status, body) = h.call_admin(Method::PATCH, &path, Some(settings)).await;
    assert_eq!(status, 200, "{body}");
}

/// The app's server, asking for one step.
async fn step(
    h: &Harness,
    app: &TestApp,
    name: &str,
    body: Value,
    headers: &[(&'static str, &str)],
) -> (u16, Value) {
    let mut request = h
        .browser(app)
        .client
        .post(format!("{}/v1/flow/{name}", app.origin))
        .bearer_auth(&app.secret_key)
        .json(&body);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = request.send().await.unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or(Value::Null))
}

fn authorize(app: &TestApp, provider: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("response_type", "code"),
            ("client_id", &app.id),
            ("redirect_uri", REDIRECT),
            ("state", "the-state"),
            ("code_challenge", &crypto::pkce_challenge(VERIFIER)),
            ("code_challenge_method", "S256"),
            ("in_app", "1"),
            ("provider", provider),
        ])
        .finish();
    format!("/oauth/authorize?{query}")
}

/// Press a provider's button in the app; returns where they land in the app.
async fn press(h: &Harness, app: &TestApp, provider: &str) -> Page {
    let page = h.browser(app).get(&authorize(app, provider)).await;
    assert!(page.url.starts_with(REDIRECT), "{} {}", page.url, page.body);
    assert_eq!(page.query("state").as_deref(), Some("the-state"));
    page
}

async fn arrive(h: &Harness, app: &TestApp, page: &Page) -> (u16, Value) {
    let token = page.query("step").unwrap_or_else(|| panic!("{}", page.url));
    let body = json!({ "step": token, "code_verifier": VERIFIER });
    step(h, app, "arrive", body, &[]).await
}

fn google(h: &Harness, email: &str) {
    let profile = json!({ "sub": unique("g"), "email": email, "email_verified": true });
    h.fake.set_next("google", profile);
}

fn code_for(setup: &Value) -> String {
    let secret = decode_base32(setup["secret"].as_str().unwrap());
    code_at(&secret, chrono::Utc::now().timestamp() / STEP_SECONDS)
}

#[tokio::test]
async fn a_provider_sign_in_ends_in_the_app() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    google(&h, &address("pat"));
    let page = press(&h, &app, "google").await;
    assert_eq!(page.query("iss").as_deref(), Some(&*app.origin));
    assert!(page.query("code").is_none());
    let (status, body) = arrive(&h, &app, &page).await;
    assert_eq!(
        (status, &body["status"]),
        (200, &json!("signed_in")),
        "{body}"
    );
    assert_eq!(arrive(&h, &app, &page).await.0, 400, "once");

    // Someone who only saw the address go by can't use it.
    let page = press(&h, &app, "google").await;
    let guess = json!({ "step": page.query("step"), "code_verifier": "something-else" });
    assert_eq!(step(&h, &app, "arrive", guess, &[]).await.0, 400);
    assert_eq!(arrive(&h, &app, &page).await.0, 400);
}

#[tokio::test]
async fn a_made_up_return_address_gets_nothing() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    google(&h, &address("pat"));
    let evil = authorize(&app, "google").replace("localhost%3A3000", "evil.example");
    let forged = format!("{evil}&from_app=1");
    let start = format!(
        "/oauth/google/start?return_to={}",
        url::form_urlencoded::byte_serialize(forged.as_bytes()).collect::<String>()
    );
    let page = h.browser(&app).get(&start).await;
    assert!(page.url.starts_with(&app.origin), "{}", page.url);
    assert!(page.query("step").is_none(), "{}", page.url);
}

#[tokio::test]
async fn terms_after_a_provider_are_agreed_to_in_the_app() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let legal = json!({ "legal": { "required": true, "terms_url": "https://example.com/terms" } });
    change(&h, &app, legal).await;
    google(&h, &address("pat"));
    let page = press(&h, &app, "google").await;
    let (_, body) = arrive(&h, &app, &page).await;
    assert_eq!(body["status"], "accept_terms", "{body}");
    assert!(body.get("access_token").is_none());
    let agree = json!({ "step": body["step"] });
    let (_, body) = step(&h, &app, "terms", agree, &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");
}

#[tokio::test]
async fn required_two_factor_is_set_up_in_the_app() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let legal = json!({ "required": true, "terms_url": "https://example.com/terms" });
    change(
        &h,
        &app,
        json!({ "two_factor": "required", "legal": legal }),
    )
    .await;
    let pat = address("pat");
    google(&h, &pat);
    let page = press(&h, &app, "google").await;
    let (_, body) = arrive(&h, &app, &page).await;
    assert_eq!(body["status"], "set_up_second_factor", "{body}");
    assert!(body.get("access_token").is_none());

    let held = json!({ "step": body["step"] });
    let (status, setup) = step(&h, &app, "second-factor/start", held.clone(), &[]).await;
    assert_eq!(status, 200, "{setup}");
    assert!(setup["qr_svg"].as_str().unwrap().contains("<svg"));
    // Asking twice keeps the code they've scanned.
    let (_, again) = step(&h, &app, "second-factor/start", held.clone(), &[]).await;
    assert_eq!(again["secret"], setup["secret"]);

    let mut confirm = held.clone();
    confirm["code"] = json!("000000");
    let (status, _) = step(&h, &app, "second-factor/confirm", confirm.clone(), &[]).await;
    assert_eq!(status, 400);
    confirm["code"] = json!(code_for(&setup));
    let (_, body) = step(&h, &app, "second-factor/confirm", confirm, &[]).await;
    // Terms still come after, and the backup codes aren't lost on the way.
    assert_eq!(body["status"], "accept_terms", "{body}");
    let codes = body["backup_codes"].as_array().unwrap().clone();
    assert!(codes.len() >= 8, "{body}");
    let agree = json!({ "step": body["step"] });
    let (_, body) = step(&h, &app, "terms", agree, &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");
    assert_eq!(
        step(&h, &app, "second-factor/start", held, &[]).await.0,
        400
    );

    // From now on they're asked for it, in the app again.
    let page = press(&h, &app, "google").await;
    let (_, body) = arrive(&h, &app, &page).await;
    assert_eq!(body["status"], "second_factor", "{body}");
    let backup = json!({ "step": body["step"], "code": codes[0], "backup": true });
    let (_, body) = step(&h, &app, "second-factor", backup, &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");
}

#[tokio::test]
async fn a_provider_without_an_address_asks_in_the_app() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let path = format!("/apps/{}/providers/tiktok", app.id);
    let keys = json!({ "client_id": "own-client", "client_secret": DEV_SECRET });
    assert_eq!(h.call_admin(Method::PUT, &path, Some(keys)).await.0, 204);
    change(&h, &app, json!({ "methods": { "social": ["tiktok"] } })).await;
    let person = json!({ "data": { "user": { "open_id": unique("t"), "display_name": "Pat" } } });
    h.fake.set_next("tiktok", person);
    let page = press(&h, &app, "tiktok").await;
    // Not before the app has shown it's the one that asked.
    let pat = address("pat");
    let early = json!({ "step": page.query("step"), "email": pat });
    assert_eq!(step(&h, &app, "provider/email", early, &[]).await.0, 400);
    let (_, body) = arrive(&h, &app, &page).await;
    assert_eq!(body["status"], "needs_email", "{body}");
    assert_eq!(body["provider"], "TikTok");

    let mut proof = json!({ "step": body["step"], "email": pat });
    let (_, sent) = step(&h, &app, "provider/email", proof.clone(), &[]).await;
    assert_eq!(sent["status"], "check_email", "{sent}");
    proof["code"] = json!("000000");
    let refused = step(&h, &app, "provider/verify", proof.clone(), &[]).await;
    assert_eq!(refused.0, 400);
    proof["code"] = json!(h.inbox.code(&pat, "verification").await);
    let (_, body) = step(&h, &app, "provider/verify", proof, &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");
    let page = press(&h, &app, "tiktok").await;
    assert_eq!(arrive(&h, &app, &page).await.1["status"], "signed_in");
}

/// The newest link in someone's inbox to the app's own page.
async fn emailed(h: &Harness, to: &str, name: &str) -> url::Url {
    for _ in 0..100 {
        if let Some(mail) = h.inbox.to(to).pop() {
            let text = mail.data.replace("=\r\n", "").replace("=3D", "=");
            let text = text.replace("&amp;", "&");
            assert!(!text.contains("auth.localhost"), "{text}");
            if let Some(at) = text.find(&format!("https://acme.example/{name}?")) {
                let end = |c: char| c.is_whitespace() || "\"<>)".contains(c);
                return url::Url::parse(text[at..].split(end).next().unwrap()).unwrap();
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    panic!("no link to {name} reached {to}");
}

fn param(url: &url::Url, name: &str) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

#[tokio::test]
async fn links_in_emails_open_the_apps_page() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let links = json!({ "methods": { "email_link": true }, "pages": { "sign_in_url": PAGE } });
    change(&h, &app, links).await;
    let mine = [
        ("x-multivrs-browser", "this-browser"),
        ("x-multivrs-return-to", "/billing?a=1"),
    ];

    let pat = address("pat");
    step(&h, &app, "code", json!({ "email": pat }), &mine).await;
    let link = emailed(&h, &pat, "sign-in").await;
    assert_eq!(param(&link, "return_to").as_deref(), Some("/billing?a=1"));
    let token = json!({ "token": param(&link, "link") });
    // Looking doesn't use it up, and says whether to go on at once.
    for (headers, at_once) in [(&mine[..], true), (&[][..], false)] {
        let (_, body) = step(&h, &app, "link", token.clone(), headers).await;
        assert_eq!(body["status"], "open_link", "{body}");
        assert_eq!(body["at_once"], json!(at_once));
        assert_eq!(body["email"], json!(pat));
    }
    let (_, body) = step(&h, &app, "link/open", token.clone(), &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");
    assert_eq!(step(&h, &app, "link/open", token, &mine).await.0, 400);

    // One that proves an address only works where the account was made.
    let sam = address("sam");
    let new = json!({ "email": sam, "password": PASSWORD });
    step(&h, &app, "sign-up", new, &mine).await;
    let link = emailed(&h, &sam, "sign-in").await;
    let token = json!({ "token": param(&link, "link") });
    let other = [("x-multivrs-browser", "another")];
    assert_eq!(step(&h, &app, "link", token.clone(), &other).await.0, 400);
    let refused = step(&h, &app, "link/open", token.clone(), &other).await;
    assert_eq!(refused.0, 400);
    let (_, body) = step(&h, &app, "link/open", token, &mine).await;
    assert_eq!(body["status"], "signed_in", "{body}");

    // A return address that leaves the site is dropped.
    let away = [
        ("x-multivrs-browser", "this-browser"),
        ("x-multivrs-return-to", "//evil.example"),
    ];
    let lee = address("lee");
    step(&h, &app, "code", json!({ "email": lee }), &away).await;
    let link = emailed(&h, &lee, "sign-in").await;
    assert_eq!(param(&link, "return_to"), None);
}

#[tokio::test]
async fn invitations_and_server_links_open_the_apps_page() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pages =
        json!({ "sign_in_url": PAGE, "sign_up_url": "https://acme.example/join?from=mail" });
    change(&h, &app, json!({ "pages": pages })).await;
    let pat = address("pat");
    let path = format!("/apps/{}/invitations", app.id);
    let (status, body) = h
        .call_admin(Method::POST, &path, Some(json!({ "emails": [pat] })))
        .await;
    assert!(status < 300, "{body}");
    let link = emailed(&h, &pat, "join").await;
    assert_eq!(param(&link, "from").as_deref(), Some("mail"));
    let client = h.browser(&app).client;
    let found: Value = client
        .get(format!("{}/v1/flow/options", app.origin))
        .query(&[("invite", param(&link, "invite").unwrap())])
        .bearer_auth(&app.secret_key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(found["invited_email"], json!(pat));

    let new = json!({ "email": pat, "password": PASSWORD });
    step(&h, &app, "sign-up", new, &[]).await;
    let code = h.inbox.code(&pat, "verification").await;
    let proof = json!({ "email": pat, "code": code });
    step(&h, &app, "email/verify", proof, &[]).await;
    let id: String = sqlx::query_scalar("SELECT id FROM users WHERE email = $1")
        .bind(&pat)
        .fetch_one(&h.db)
        .await
        .unwrap();
    let made: Value = client
        .post(format!("{}/v1/users/{id}/sign-in-tokens", app.origin))
        .bearer_auth(&app.secret_key)
        .json(&json!({ "return_to": "/courses" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let link = url::Url::parse(made["url"].as_str().unwrap()).unwrap();
    assert!(link.as_str().starts_with(PAGE), "{link}");
    assert_eq!(param(&link, "return_to").as_deref(), Some("/courses"));
    let token = json!({ "token": param(&link, "link") });
    let (_, body) = step(&h, &app, "link", token.clone(), &[]).await;
    assert_eq!(body["email"], json!(pat), "{body}");
    assert_eq!(body["at_once"], json!(false));
    let (_, body) = step(&h, &app, "link/open", token, &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");
}

#[tokio::test]
async fn pages_have_to_be_pages() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let path = format!("/apps/{}/settings", app.id);
    for bad in [
        "http://acme.example/",
        "javascript:alert(1)",
        "/sign-in",
        "acme://in",
    ] {
        let body = Some(json!({ "pages": { "sign_in_url": bad } }));
        assert_eq!(
            h.call_admin(Method::PATCH, &path, body).await.0,
            400,
            "{bad}"
        );
    }
}

#[tokio::test]
async fn connecting_a_provider_finishes_with_the_person_who_asked() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let mut people = Vec::new();
    for tag in ["pat", "eve"] {
        let who = address(tag);
        h.browser(&app).register(&h.inbox, &who, PASSWORD).await;
        let body = json!({ "identifier": who, "password": PASSWORD });
        let (_, body) = step(&h, &app, "password", body, &[]).await;
        people.push(body["access_token"].as_str().unwrap().to_string());
    }
    let client = h.browser(&app).client;
    let call = async |who: &str, path: &str, body: Value| {
        let url = format!("{}/v1/me/{path}", app.origin);
        let sent = client.post(url).bearer_auth(who).json(&body).send().await;
        let sent = sent.unwrap();
        (sent.status().as_u16(), sent.json::<Value>().await.unwrap())
    };
    let (pat, eve) = (&people[0], &people[1]);
    google(&h, &address("other"));
    let asked = json!({
        "provider": "google",
        "return_to": "http://localhost:3000/settings?tab=account",
        "in_app": true,
    });
    let (status, body) = call(eve, "connect", asked).await;
    assert_eq!(status, 200, "{body}");
    // Straight there and back: no page of ours in between.
    let page = h.browser(&app).get(body["url"].as_str().unwrap()).await;
    assert!(
        page.url
            .starts_with("http://localhost:3000/settings?tab=account"),
        "{} {}",
        page.url,
        page.body
    );
    let token = json!({ "token": page.query("connect_token").unwrap() });
    // Eve sent Pat her link, so Pat's Google came back: it joins neither.
    let refused = call(pat, "connect/finish", token.clone()).await;
    assert_eq!(refused.0, 400);
    let linked: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identities WHERE app_id = $1 AND kind = 'google'")
            .bind(&app.id)
            .fetch_one(&h.db)
            .await
            .unwrap();
    assert_eq!(linked, 0);
    // The one who asked can.
    let (status, body) = call(eve, "connect/finish", token.clone()).await;
    assert_eq!(status, 200, "{body}");
    assert!(body["notice"].as_str().unwrap().contains("Google"));
    assert_eq!(call(eve, "connect/finish", token).await.0, 400, "once");
}

#[tokio::test]
async fn an_app_answers_at_its_old_address_too() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let old = app.origin.replace(".auth.localhost", ".old-auth.localhost");
    let client = h.browser(&app).client;
    for origin in [&app.origin, &old] {
        let url = format!("{origin}/.well-known/openid-configuration");
        let found: Value = client.get(url).send().await.unwrap().json().await.unwrap();
        assert_eq!(&found["issuer"], &json!(origin));
        let sent = client
            .post(format!("{origin}/v1/flow/code"))
            .bearer_auth(&app.secret_key)
            .json(&json!({ "email": address("pat") }))
            .send()
            .await
            .unwrap();
        assert_eq!(sent.status(), 200);
    }
    let path = format!("/apps/{}/domain", app.id);
    let ours = Some(json!({ "domain": "x.old-auth.localhost" }));
    assert_eq!(h.call_admin(Method::PUT, &path, ours).await.0, 400);
}
