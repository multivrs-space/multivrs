//! An app that speaks its visitors' language, in its own words, from its own
//! address.

mod support;

use reqwest::header::ACCEPT_LANGUAGE;
use serde_json::{Value, json};
use support::{Harness, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn address(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..10];
    format!("{tag}{unique}@example.com")
}

async fn admin(h: &Harness, method: &str, path: &str, body: Value) -> (u16, Value) {
    let path = path.strip_prefix("/admin").unwrap();
    let body = (!body.is_null()).then_some(body);
    h.call_admin(method.parse().unwrap(), path, body).await
}

async fn page(h: &Harness, app: &TestApp, path: &str, language: &str) -> String {
    let client = &h.browser(app).client;
    let request = client.get(format!("{}{path}", app.origin));
    let response = request.header(ACCEPT_LANGUAGE, language).send().await;
    response.unwrap().text().await.unwrap()
}

async fn options(h: &Harness, app: &TestApp, language: &str) -> Value {
    let client = &h.browser(app).client;
    let request = client
        .get(format!("{}/v1/flow/options", app.origin))
        .bearer_auth(&app.secret_key)
        .header(ACCEPT_LANGUAGE, language);
    request.send().await.unwrap().json().await.unwrap()
}

#[tokio::test]
async fn pages_forms_and_emails_speak_the_visitors_language() {
    let h = Harness::start().await;
    let mut settings = default_settings();
    settings["methods"]["email_code"] = json!(true);
    settings["wording"] = json!({ "fr": { "Create an account": "Rejoignez-nous" }, "nl": { "Password": "Wachtwoord" } });
    let app = h.create_app(settings).await;
    let french = page(&h, &app, "/sign-in", "fr-CA,en;q=0.5").await;
    assert!(french.contains("<html lang=\"fr\""), "{french}");
    assert!(french.contains("Connexion à"), "{french}");
    assert!(french.contains("Rejoignez-nous"), "{french}");
    assert!(french.contains("name=\"csrf\""));
    let dutch = page(&h, &app, "/sign-in", "nl").await;
    assert!(dutch.contains("Wachtwoord"), "{dutch}");
    let english = page(&h, &app, "/sign-in", "en-GB,fr;q=0.9").await;
    assert!(english.contains("<html lang=\"en\""));
    assert!(english.contains("Create an account"));

    // The app's choice of language lasts for the visit.
    let browser = h.browser(&app);
    browser.get("/sign-in?ui_locales=de").await;
    let next = browser.get("/forgot-password").await;
    assert!(next.body.contains("Passwort"), "{}", next.body);

    assert_eq!(
        options(&h, &app, "fr").await["phrases"]["Create an account"],
        "Rejoignez-nous"
    );
    assert_eq!(options(&h, &app, "en").await["phrases"], json!({}));
    let post = |path: &str, body: Value| {
        let client = h.browser(&app).client;
        let request = client
            .post(format!("{}/v1/flow/{path}", app.origin))
            .bearer_auth(&app.secret_key)
            .header(ACCEPT_LANGUAGE, "es");
        async move { request.json(&body).send().await.unwrap() }
    };
    let wrong = post(
        "password",
        json!({ "identifier": "a@example.com", "password": "nope nope" }),
    );
    let wrong: Value = wrong.await.json().await.unwrap();
    let message = wrong["error"]["message"].as_str().unwrap();
    assert!(message.contains("contraseña"), "{message}");

    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    post("code", json!({ "email": pat })).await;
    // Accents are encoded in a raw subject, so read the text instead.
    let newest = h.inbox.to(&pat).pop().unwrap();
    assert!(newest.data.contains("para iniciar sesi"), "{}", newest.data);
}

#[tokio::test]
async fn emails_say_what_the_app_wrote() {
    let h = Harness::start().await;
    let mut settings = default_settings();
    settings["emails"] = json!({
        "from_name": "Acme Team",
        "reply_to": "help@acme.test",
        "templates": { "verify_email": { "subject": "{{code}} verification for {{app}}", "body": "Hello <there>.\n\n{{code}}\n\nSee you soon." } },
    });
    let app = h.create_app(settings).await;
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let mail = h.inbox.to(&pat).remove(0);
    assert!(mail.data.contains("Acme Team"), "{}", mail.data);
    assert!(
        mail.data.contains("Reply-To: help@acme.test"),
        "{}",
        mail.data
    );
    assert!(mail.data.contains("Hello &lt;there&gt;."), "{}", mail.data);
    assert!(mail.data.contains("See you soon."));

    let bad = json!({ "emails": { "templates": { "reset_password": { "subject": "Hi", "body": "No code." } } } });
    let (status, body) = admin(&h, "PUT", &format!("/admin/apps/{}/settings", app.id), bad).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (400, &json!("invalid_emails")),
        "{body}"
    );
}

#[tokio::test]
async fn an_apps_own_mail_server_sends_its_emails() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let path = format!("/admin/apps/{}/sender", app.id);
    let sender = |port: u16| json!({ "host": "127.0.0.1", "port": port, "username": "acme", "password": "s3cret", "from_address": "hello@acme.test" });
    let (status, body) = admin(&h, "PUT", &path, sender(h.inbox.port)).await;
    assert_eq!(status, 200, "{body}");
    let (_, shown) = admin(&h, "GET", &path, Value::Null).await;
    assert_eq!(shown["sender"]["host"], "127.0.0.1");
    assert!(!shown.to_string().contains("s3cret") && !shown.to_string().contains("password"));
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let mail = h.inbox.to(&pat).remove(0);
    assert!(mail.data.contains("hello@acme.test"), "{}", mail.data);

    // Another server needs the password again, and a dead one locks nobody out.
    let mut moved = sender(1);
    moved["host"] = json!("localhost");
    moved.as_object_mut().unwrap().remove("password");
    assert_eq!(admin(&h, "PUT", &path, moved).await.0, 400);
    assert_eq!(admin(&h, "PUT", &path, sender(1)).await.0, 200);
    let sam = address("sam");
    h.browser(&app).register(&h.inbox, &sam, PASSWORD).await;
    assert!(h.inbox.to(&sam)[0].data.contains("auth@example.test"));
    let (_, shown) = admin(&h, "GET", &path, Value::Null).await;
    assert!(shown["sender"]["failure"].is_string(), "{shown}");
}

#[tokio::test]
async fn custom_css_reaches_the_page_and_cannot_leave_its_place() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let path = format!("/admin/apps/{}/settings", app.id);
    let css = |css: &str| {
        let mut settings = default_settings();
        settings["branding"] = json!({ "custom_css": css });
        settings
    };
    let (status, body) = admin(&h, "PUT", &path, css("</style><script>alert(1)</script>")).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (400, &json!("invalid_css")),
        "{body}"
    );
    assert_eq!(
        admin(&h, "PUT", &path, css(".card { border: 0 }")).await.0,
        200
    );
    let html = page(&h, &app, "/sign-in", "en").await;
    assert!(html.contains("<style>.card { border: 0 }</style>"));
}

#[tokio::test]
async fn an_app_answers_on_its_own_domain_and_its_first_address() {
    let h = Harness::start().await;
    let mut app = h.create_app(default_settings()).await;
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let first = app.origin.clone();
    let name = format!("login-{}.localhost", &app.id[4..12].to_ascii_lowercase());
    let path = format!("/admin/apps/{}/domain", app.id);
    for bad in ["localhost", "x.auth.localhost", "10.0.0.1", "a b.com"] {
        assert_eq!(
            admin(&h, "PUT", &path, json!({ "domain": bad })).await.0,
            400,
            "{bad}"
        );
    }
    let own = format!("http://{name}:{}", h.port);
    app.origin = own.clone();
    let discovery = async |origin: &str| {
        let client = h.browser(&app).client;
        client
            .get(format!("{origin}/.well-known/openid-configuration"))
            .send()
            .await
            .unwrap()
    };
    admin(&h, "PUT", &path, json!({ "domain": name })).await;
    assert_eq!(discovery(&own).await.status(), 404, "not before it's ready");
    let (_, body) = admin(&h, "PUT", &path, json!({ "domain": name, "active": true })).await;
    assert_eq!(body["issuer"], json!(own));
    for origin in [&own, &first] {
        let found: Value = discovery(origin).await.json().await.unwrap();
        assert_eq!(&found["issuer"], &json!(origin));
    }
    let browser = h.browser(&app);
    let page = browser.sign_in(&pat, PASSWORD).await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    assert!(page.url.starts_with(&own));

    // Our edge says which domain it's for; nobody else can.
    let through = async |secret: &str| {
        let client = h.browser(&app).client;
        let request = client
            .get(format!("http://auth.localhost:{}/sign-in", h.port))
            .header("x-multivrs-proxy", secret)
            .header("x-multivrs-host", &name);
        request.send().await.unwrap().status().as_u16()
    };
    assert_eq!(through(support::PROXY_SECRET).await, 200);
    assert_eq!(through("guess").await, 404);

    let other = h.create_app(default_settings()).await;
    let taken = format!("/admin/apps/{}/domain", other.id);
    let (status, _) = admin(&h, "PUT", &taken, json!({ "domain": name, "active": true })).await;
    assert_eq!(status, 400);
}
