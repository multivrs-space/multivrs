//! The API behind `<SignIn />` and `<SignUp />`, end to end against real
//! Postgres. Run with scripts/test-auth.sh.

mod support;

use multivrs_auth::second_factor::{STEP_SECONDS, code_at};
use serde_json::{Value, json};
use support::passkey::Authenticator;
use support::{Harness, REDIRECT, TestApp, decode_base32, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn email(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..8];
    format!("{tag}-{unique}@example.com")
}

/// The app's own server, or a page of it, calling the API.
struct Form<'a> {
    h: &'a Harness,
    app: &'a TestApp,
    headers: Vec<(&'static str, String)>,
}

impl Form<'_> {
    async fn send(&self, path: &str, body: Value) -> (u16, Value) {
        let mut request = self
            .h
            .browser(self.app)
            .client
            .post(format!("{}/v1/flow/{path}", self.app.origin))
            .json(&body);
        for (name, value) in &self.headers {
            request = request.header(*name, value);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }
}

fn server<'a>(h: &'a Harness, app: &'a TestApp) -> Form<'a> {
    Form {
        h,
        app,
        headers: vec![
            ("authorization", format!("Bearer {}", app.secret_key)),
            ("x-multivrs-client-ip", "203.0.113.9".into()),
            ("x-multivrs-client-agent", "Their Browser".into()),
        ],
    }
}

fn message(answer: &(u16, Value)) -> &str {
    answer.1["error"]["message"].as_str().unwrap_or_default()
}

#[tokio::test]
async fn an_app_signs_people_up_and_in_on_its_own_pages() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let form = server(&h, &app);
    let pat = email("pat");

    let new = json!({ "email": pat, "password": PASSWORD, "name": " Pat " });
    let (status, answer) = form.send("sign-up", new).await;
    assert_eq!((status, &answer["status"]), (200, &json!("check_email")));
    // No link in the mail: it would open a page that isn't the app's.
    let code = h.inbox.code(&pat, "").await;
    assert!(!h.inbox.to(&pat)[0].data.contains("/sign-in/link"));

    let wrong = if code == "111111" { "222222" } else { "111111" };
    let refused = form
        .send("email/verify", json!({ "email": pat, "code": wrong }))
        .await;
    assert_eq!(refused.0, 400);
    assert!(message(&refused).contains("incorrect"), "{refused:?}");

    let (status, answer) = form
        .send("email/verify", json!({ "email": pat, "code": code }))
        .await;
    assert_eq!((status, &answer["status"]), (200, &json!("signed_in")));
    let access = answer["access_token"].as_str().unwrap();
    let refresh = answer["refresh_token"].as_str().unwrap();

    // The tokens are the usual ones.
    let me: Value = h
        .browser(&app)
        .client
        .get(format!("{}/oauth/userinfo", app.origin))
        .bearer_auth(access)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me["email"], json!(pat));
    let renewed = h
        .browser(&app)
        .client
        .post(format!("{}/oauth/token", app.origin))
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
            ("client_id", &app.id),
            ("client_secret", &app.secret_key),
        ])
        .send()
        .await
        .unwrap();
    assert_eq!(renewed.status(), 200);

    // The visitor is on record, not the app's server.
    let (ip, agent): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT ip::text, user_agent FROM sessions WHERE app_id = $1")
            .bind(&app.id)
            .fetch_one(&h.db)
            .await
            .unwrap();
    assert!(ip.unwrap().starts_with("203.0.113.9"));
    assert_eq!(agent.as_deref(), Some("Their Browser"));

    let (status, answer) = form
        .send(
            "password",
            json!({ "identifier": pat, "password": PASSWORD }),
        )
        .await;
    assert_eq!((status, &answer["status"]), (200, &json!("signed_in")));
    let refused = form
        .send("password", json!({ "identifier": pat, "password": "nope" }))
        .await;
    assert_eq!(message(&refused), "Email or password is incorrect.");
}

#[tokio::test]
async fn codes_and_password_resets_work_from_the_apps_own_form() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let form = server(&h, &app);
    let pat = email("pat");

    let (status, _) = form.send("code", json!({ "email": pat })).await;
    assert_eq!(status, 200);
    let code = h.inbox.code(&pat, "").await;
    let (status, answer) = form
        .send("code/verify", json!({ "email": pat, "code": code }))
        .await;
    assert_eq!((status, &answer["status"]), (200, &json!("signed_in")));

    let already = h.inbox.to(&pat).len();
    // The same answer whether or not there's an account.
    let (status, known) = form.send("forgot", json!({ "email": pat })).await;
    let (_, unknown) = form.send("forgot", json!({ "email": email("no") })).await;
    assert_eq!((status, &known["status"]), (200, &unknown["status"]));
    for _ in 0..100 {
        if h.inbox.to(&pat).len() > already {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    let code = h.inbox.code(&pat, "").await;
    let reset = json!({ "email": pat, "code": code, "password": PASSWORD });
    let (status, answer) = form.send("reset", reset).await;
    assert_eq!((status, &answer["status"]), (200, &json!("signed_in")));
    let (status, _) = form
        .send(
            "password",
            json!({ "identifier": pat, "password": PASSWORD }),
        )
        .await;
    assert_eq!(status, 200);
}

#[tokio::test]
async fn two_factor_is_asked_for_in_the_apps_own_form() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let form = server(&h, &app);
    let pat = email("pat");
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;

    // Turn it on from the account page.
    let csrf = browser.get("/account").await.csrf();
    let page = browser
        .post("/account/two-factor", &[("csrf", &csrf)])
        .await;
    let at = page.body.find("data-copy=\"").expect("a secret") + "data-copy=\"".len();
    let secret: String = page.body[at..]
        .chars()
        .take_while(char::is_ascii_alphanumeric)
        .collect();
    let secret = decode_base32(&secret);
    let step = chrono::Utc::now().timestamp() / STEP_SECONDS;
    browser
        .post(
            "/account/two-factor/confirm",
            &[
                ("csrf", &page.csrf()),
                ("return_to", "/account"),
                ("code", &code_at(&secret, step)),
            ],
        )
        .await;

    let sign_in = json!({ "identifier": pat, "password": PASSWORD });
    let (status, answer) = form.send("password", sign_in).await;
    assert_eq!((status, &answer["status"]), (200, &json!("second_factor")));
    assert!(answer["access_token"].is_null());
    let held = answer["step"].as_str().unwrap();
    let refused = form
        .send("second-factor", json!({ "step": held, "code": "000000" }))
        .await;
    assert_eq!(refused.0, 400);
    // Codes work once, so the next one along.
    let next = json!({ "step": held, "code": code_at(&secret, step + 1) });
    let (status, answer) = form.send("second-factor", next.clone()).await;
    assert_eq!((status, &answer["status"]), (200, &json!("signed_in")));
    let again = form.send("second-factor", next).await;
    assert_eq!(again.1["error"]["code"], json!("expired"));
}

#[tokio::test]
async fn only_the_app_itself_may_use_its_sign_in_api() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let other = h.create_app(default_settings()).await;
    let body = json!({ "identifier": email("pat"), "password": PASSWORD });
    let with = |headers| Form {
        h: &h,
        app: &app,
        headers,
    };

    assert_eq!(with(vec![]).send("password", body.clone()).await.0, 401);
    let theirs = vec![("authorization", format!("Bearer {}", other.secret_key))];
    assert_eq!(with(theirs).send("password", body.clone()).await.0, 401);
    let elsewhere = vec![("origin", "https://evil.example".to_string())];
    assert_eq!(with(elsewhere).send("password", body.clone()).await.0, 401);

    // A page of the app: refused for the password, not for who's asking. It
    // can't say where it's calling from.
    let page = vec![
        ("origin", "http://localhost:3000".to_string()),
        ("x-multivrs-client-ip", "203.0.113.77".to_string()),
    ];
    let answer = with(page).send("password", body).await;
    assert_eq!(message(&answer), "Email or password is incorrect.");
    let spoofed: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_log WHERE app_id = $1 AND ip::text LIKE '203.0.113.77%'",
    )
    .bind(&app.id)
    .fetch_one(&h.db)
    .await
    .unwrap();
    assert_eq!(spoofed, 0);
}

#[tokio::test]
async fn the_form_learns_what_to_show() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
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
    assert_eq!(options["password"], json!(true));
    assert_eq!(options["providers"], json!(["google", "github"]));
    assert_eq!(options["waitlist"], json!(false));
}

#[tokio::test]
async fn a_google_button_in_the_app_goes_straight_to_google() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = email("pat");
    let start = format!(
        "/oauth/authorize?response_type=code&client_id={}&redirect_uri={}&state=st-9&provider=google\
         &code_challenge={}&code_challenge_method=S256",
        app.id,
        url::form_urlencoded::byte_serialize(REDIRECT.as_bytes()).collect::<String>(),
        multivrs_auth::crypto::pkce_challenge(&"v".repeat(64)),
    );
    h.fake.set_next(
        "google",
        json!({ "sub": pat, "email": pat, "email_verified": true, "name": "Pat" }),
    );
    let back = h.browser(&app).get(&start).await;
    assert!(back.url.starts_with(REDIRECT), "{}", back.url);
    assert!(back.query("code").is_some());
    assert_eq!(back.query("state").as_deref(), Some("st-9"));

    // What goes wrong is told to the app, not shown on a page of ours.
    sqlx::query("UPDATE users SET banned = true WHERE app_id = $1")
        .bind(&app.id)
        .execute(&h.db)
        .await
        .unwrap();
    let back = h.browser(&app).get(&start).await;
    assert!(back.url.starts_with(REDIRECT), "{}", back.url);
    assert_eq!(back.query("error").as_deref(), Some("access_denied"));
    let why = back.query("error_description").unwrap();
    assert!(why.contains("can't sign in"), "{why}");
    assert_eq!(back.query("state").as_deref(), Some("st-9"));
}

// ---------------------------------------------------------------- passkeys

const SITE: &str = "http://localhost:3000";

impl Form<'_> {
    /// The same caller, with the person on a page at this address.
    fn at(mut self, origin: &str) -> Self {
        self.headers.push(("x-multivrs-origin", origin.into()));
        self
    }

    async fn use_passkey(&self, device: &Authenticator) -> (u16, Value) {
        let (status, asked) = self.send("passkey/start", json!({})).await;
        assert_eq!(status, 200, "{asked}");
        let credential = device.sign_in(&asked["passkey"]);
        let body = json!({ "step": asked["step"], "credential": credential });
        self.send("passkey/finish", body).await
    }
}

async fn options(h: &Harness, app: &TestApp, origin: &str) -> Value {
    let client = h.browser(app).client;
    let asked = client.get(format!("{}/v1/flow/options", app.origin));
    let response = asked.header("origin", origin).send().await.unwrap();
    response.json().await.unwrap()
}

/// Add one from a page of the app, with the person's own token.
async fn add_passkey(
    h: &Harness,
    app: &TestApp,
    token: &str,
    site: &str,
) -> Result<Authenticator, Value> {
    let client = h.browser(app).client;
    let send = async |path: &str, body: Value| {
        let response = client
            .post(format!("{}/v1/me/passkeys/{path}", app.origin))
            .bearer_auth(token)
            .header("origin", site)
            .json(&body)
            .send()
            .await
            .unwrap();
        let ok = response.status() == 200;
        let body: Value = response.json().await.unwrap();
        if ok { Ok(body) } else { Err(body) }
    };
    let started = send("start", json!({})).await?;
    let (device, credential) = Authenticator::create(site, &started["options"]);
    let made = json!({ "token": started["token"], "credential": credential });
    send("finish", made.clone()).await?;
    assert!(send("finish", made).await.is_err(), "used twice");
    Ok(device)
}

#[tokio::test]
async fn passkeys_are_added_and_used_on_the_apps_own_site() {
    let h = Harness::start().await;
    let mut settings = default_settings();
    settings["methods"]["passkey"] = json!(true);
    settings["two_factor"] = json!("required");
    settings["allowed_redirect_urls"] = json!([REDIRECT, "http://localhost:4000/callback"]);
    let app = h.create_app(settings.clone()).await;
    let pat = email("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let form = server(&h, &app).at(SITE);

    // Signed in with a password, this app would want a second factor. Turn
    // that off for a moment to get in and add a passkey.
    settings["two_factor"] = json!("off");
    h.put_settings(&app, settings.clone()).await;
    let (_, inside) = form
        .send(
            "password",
            json!({ "identifier": pat, "password": PASSWORD }),
        )
        .await;
    let token = inside["access_token"].as_str().expect("signed in");
    let mut device = add_passkey(&h, &app, token, SITE).await.unwrap();
    settings["two_factor"] = json!("required");
    h.put_settings(&app, settings.clone()).await;

    // From the app's server, and from a page with no server behind it. Either
    // way it counts as two factors.
    let (status, answer) = form.use_passkey(&device).await;
    assert_eq!((status, &answer["status"]), (200, &json!("signed_in")));
    let page = Form {
        h: &h,
        app: &app,
        headers: vec![("origin", SITE.into())],
    };
    let (status, answer) = page.use_passkey(&device).await;
    assert_eq!((status, &answer["status"]), (200, &json!("signed_in")));
    let methods: Vec<(bool,)> = sqlx::query_as(
        "SELECT two_factor FROM sessions WHERE app_id = $1 ORDER BY created_at DESC LIMIT 2",
    )
    .bind(&app.id)
    .fetch_all(&h.db)
    .await
    .unwrap();
    assert_eq!(methods, [(true,), (true,)]);

    // Agreeing to new terms on the way in doesn't make it count for less.
    settings["legal"] = json!({ "terms_url": "https://acme.example/terms", "required": true });
    h.put_settings(&app, settings.clone()).await;
    let (_, answer) = form.use_passkey(&device).await;
    if answer["status"] == "accept_terms" {
        let agreed = form.send("terms", json!({ "step": answer["step"] })).await;
        assert_eq!(agreed.1["status"], "signed_in", "{agreed:?}");
        let (two_factor,): (bool,) = sqlx::query_as(
            "SELECT two_factor FROM sessions WHERE app_id = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(&app.id)
        .fetch_one(&h.db)
        .await
        .unwrap();
        assert!(two_factor);
    } else {
        panic!("terms weren't asked for: {answer}");
    }

    // A touch alone isn't enough.
    device.verifies_user = false;
    assert_eq!(form.use_passkey(&device).await.0, 400);
    device.verifies_user = true;
    // Nor is one made for another of its sites, or for a site that isn't this app's.
    let elsewhere = server(&h, &app).at("http://localhost:4000");
    assert_eq!(elsewhere.use_passkey(&device).await.0, 400);
    for stranger in ["https://evil.example", "http://127.0.0.1:3000", ""] {
        let refused = server(&h, &app)
            .at(stranger)
            .send("passkey/start", json!({}))
            .await;
        assert_eq!(refused.1["error"]["code"], "wrong_address", "{stranger}");
    }
    let refused = add_passkey(&h, &app, token, "https://evil.example").await;
    assert_eq!(refused.err().unwrap()["error"]["code"], "wrong_address");

    // Turned off, it's neither offered nor taken.
    assert_eq!(options(&h, &app, SITE).await["passkey"], true);
    settings["methods"]["passkey"] = json!(false);
    h.put_settings(&app, settings).await;
    assert_eq!(options(&h, &app, SITE).await["passkey"], false);
    assert_eq!(form.send("passkey/start", json!({})).await.0, 400);
}

#[tokio::test]
async fn a_site_with_and_without_www_shares_its_passkeys() {
    let h = Harness::start().await;
    let mut settings = default_settings();
    settings["methods"]["passkey"] = json!(true);
    settings["allowed_redirect_urls"] = json!([
        "https://acme.example/api/auth/callback",
        "https://www.acme.example/api/auth/callback",
        "https://shop.acme.example/api/auth/callback",
    ]);
    let app = h.create_app(settings).await;
    for (site, name) in [
        ("https://acme.example", "acme.example"),
        ("https://www.acme.example", "acme.example"),
        ("https://shop.acme.example", "shop.acme.example"),
    ] {
        let form = server(&h, &app).at(site);
        let (status, asked) = form.send("passkey/start", json!({})).await;
        assert_eq!(status, 200, "{asked}");
        assert_eq!(asked["passkey"]["publicKey"]["rpId"], name);
    }
}
