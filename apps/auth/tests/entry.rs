//! Guests, terms, the bot check, one-time links, Google's own prompt, and what
//! an app adds to its tokens.

mod support;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use reqwest::Method;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use support::{DEV_SECRET, Harness, REDIRECT, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn address(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..10];
    format!("{tag}{unique}@example.com")
}

async fn change(h: &Harness, app: &TestApp, settings: Value) -> (u16, Value) {
    let path = format!("/apps/{}/settings", app.id);
    h.call_admin(Method::PATCH, &path, Some(settings)).await
}

/// The app's own server, calling for a visitor who may have a session.
async fn step(
    h: &Harness,
    app: &TestApp,
    path: &str,
    body: Value,
    extra: &[(&str, &str)],
) -> (u16, Value) {
    let mut request = h
        .browser(app)
        .client
        .post(format!("{}/v1/flow/{path}", app.origin))
        .bearer_auth(&app.secret_key)
        .json(&body);
    for (name, value) in extra {
        request = request.header(*name, *value);
    }
    let response = request.send().await.unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or(Value::Null))
}

fn claims(token: &Value) -> Value {
    let token = token.as_str().expect("a token");
    let body = token.split('.').nth(1).unwrap();
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).unwrap()).unwrap()
}

fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name]
        .as_str()
        .unwrap_or_else(|| panic!("no {name}: {value}"))
}

async fn refreshes(h: &Harness, app: &TestApp, token: &str) -> bool {
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", token),
        ("client_id", &*app.id),
        ("client_secret", &*app.secret_key),
    ];
    let url = format!("{}/oauth/token", app.origin);
    let sent = h.browser(app).client.post(url).form(&form).send().await;
    sent.unwrap().status() == 200
}

#[tokio::test]
async fn a_guest_becomes_the_account_they_make() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (status, _) = step(&h, &app, "guest", json!({}), &[]).await;
    assert_eq!(status, 400, "off until it's turned on");
    let (status, body) = change(&h, &app, json!({ "methods": { "guest": true } })).await;
    assert_eq!(status, 200, "{body}");

    let (status, guest) = step(&h, &app, "guest", json!({}), &[]).await;
    assert_eq!(status, 200, "{guest}");
    let who = claims(&guest["access_token"]);
    assert_eq!(who["guest"], true);
    let session = [("x-multivrs-session", text(&guest, "refresh_token"))];

    // The same guest again, not another one.
    let (status, again) = step(&h, &app, "guest", json!({}), &session).await;
    assert_eq!(status, 200, "{again}");
    assert_eq!(claims(&again["access_token"])["sub"], who["sub"]);

    let pat = address("pat");
    let new = json!({ "email": pat, "password": PASSWORD, "name": "Pat" });
    step(&h, &app, "sign-up", new, &session).await;
    let code = h.inbox.code(&pat, "").await;
    let proof = json!({ "email": pat, "code": code });
    let (status, joined) = step(&h, &app, "email/verify", proof, &session).await;
    assert_eq!(status, 200, "{joined}");
    let now = claims(&joined["access_token"]);
    assert_eq!(
        now["sub"], who["sub"],
        "what the app kept for them stays theirs"
    );
    assert!(now.get("guest").is_none());
    // Whoever else had the guest's session isn't let into the account.
    assert!(!refreshes(&h, &app, text(&guest, "refresh_token")).await);
    assert!(refreshes(&h, &app, text(&joined, "refresh_token")).await);

    // The password works, for the one account there is.
    let password = json!({ "identifier": pat, "password": PASSWORD });
    let (status, back) = step(&h, &app, "password", password.clone(), &[]).await;
    assert_eq!(status, 200, "{back}");
    assert_eq!(claims(&back["access_token"])["sub"], who["sub"]);

    // Signing in to an account that was there already keeps that account.
    let (_, other) = step(&h, &app, "guest", json!({}), &[]).await;
    let session = [("x-multivrs-session", text(&other, "refresh_token"))];
    let (status, back) = step(&h, &app, "password", password, &session).await;
    assert_eq!(status, 200, "{back}");
    assert_eq!(claims(&back["access_token"])["sub"], who["sub"]);
    assert!(!refreshes(&h, &app, text(&other, "refresh_token")).await);
}

#[tokio::test]
async fn a_guest_on_the_hosted_pages() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    change(&h, &app, json!({ "methods": { "guest": true } })).await;
    let browser = h.browser(&app);
    let start = format!(
        "/oauth/authorize?client_id={}&redirect_uri={REDIRECT}&response_type=code&state=s1",
        app.id
    );
    let page = browser.get(&start).await;
    assert_eq!(page.path(), "/sign-in");
    assert!(page.body.contains("Continue as a guest"));
    let back = page.query("return_to").unwrap();
    let form = [("csrf", &*page.csrf()), ("return_to", &*back)];
    let page = browser.post("/sign-in/guest", &form).await;
    assert!(page.url.starts_with(REDIRECT), "{}", page.url);
    assert!(page.query("code").is_some());

    // Asked to sign in again, a guest gets the form; their account page does too.
    assert_eq!(browser.get(&start).await.path(), "/sign-in");
    assert_eq!(browser.get("/account").await.path(), "/sign-up");
    let guest: String = sqlx::query_scalar("SELECT id FROM users WHERE app_id = $1 AND guest")
        .bind(&app.id)
        .fetch_one(&h.db)
        .await
        .unwrap();
    let pat = address("pat");
    let page = browser.register(&h.inbox, &pat, PASSWORD).await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    let now: Vec<(String, bool)> = sqlx::query_as("SELECT id, guest FROM users WHERE app_id = $1")
        .bind(&app.id)
        .fetch_all(&h.db)
        .await
        .unwrap();
    assert_eq!(now, [(guest, false)]);
}

#[tokio::test]
async fn nobody_gets_in_without_agreeing_to_the_terms() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (status, _) = change(&h, &app, json!({ "legal": { "required": true } })).await;
    assert_eq!(status, 400, "there's nothing to agree to");
    let legal = json!({ "legal": { "required": true, "terms_url": "https://example.com/terms" } });
    assert_eq!(change(&h, &app, legal).await.0, 200);

    let pat = address("pat");
    let mut new = json!({ "email": pat, "password": PASSWORD });
    let (status, body) = step(&h, &app, "sign-up", new.clone(), &[]).await;
    assert_eq!(status, 400, "{body}");
    new["accepts_terms"] = json!(true);
    assert_eq!(step(&h, &app, "sign-up", new, &[]).await.0, 200);
    let code = h.inbox.code(&pat, "").await;
    let proof = json!({ "email": pat, "code": code });
    let (_, body) = step(&h, &app, "email/verify", proof, &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");

    // Someone who came by code never saw the box, so they're asked.
    let sam = address("sam");
    step(&h, &app, "code", json!({ "email": sam }), &[]).await;
    let code = h.inbox.code(&sam, "").await;
    let proof = json!({ "email": sam, "code": code });
    let (_, body) = step(&h, &app, "code/verify", proof, &[]).await;
    assert_eq!(body["status"], "accept_terms", "{body}");
    assert!(body.get("access_token").is_none());
    let agree = json!({ "step": body["step"] });
    let (_, body) = step(&h, &app, "terms", agree.clone(), &[]).await;
    assert_eq!(body["status"], "signed_in", "{body}");
    assert_eq!(step(&h, &app, "terms", agree, &[]).await.0, 400, "once");

    // A guest who agreed isn't asked again for the account they make.
    change(&h, &app, json!({ "methods": { "guest": true } })).await;
    let (_, body) = step(&h, &app, "guest", json!({}), &[]).await;
    assert_eq!(body["status"], "accept_terms", "{body}");
    let (_, guest) = step(&h, &app, "terms", json!({ "step": body["step"] }), &[]).await;
    let session = [("x-multivrs-session", text(&guest, "refresh_token"))];
    let lee = address("lee");
    step(&h, &app, "code", json!({ "email": lee }), &session).await;
    let code = h.inbox.code(&lee, "").await;
    let proof = json!({ "email": lee, "code": code });
    let (_, body) = step(&h, &app, "code/verify", proof, &session).await;
    assert_eq!(body["status"], "signed_in", "{body}");

    // And on the hosted pages.
    let kim = address("kim");
    let browser = h.browser(&app);
    let page = browser.sign_in_with_code(&h.inbox, &kim).await;
    assert_eq!(page.path(), "/account/terms", "{}", page.body);
    let form = [("csrf", &*page.csrf()), ("return_to", "/account")];
    let page = browser.post("/account/terms", &form).await;
    assert_eq!(page.path(), "/account");
}

fn solve(puzzle: &Value) -> String {
    let (salt, target) = (text(puzzle, "salt"), text(puzzle, "target"));
    let number = (0..puzzle["numbers"].as_u64().unwrap())
        .find(|number| {
            let hash = Sha256::digest(format!("{salt}{number}"));
            hash.iter().map(|b| format!("{b:02x}")).collect::<String>() == target
        })
        .expect("a number");
    json!({ "salt": salt, "number": number, "signature": puzzle["signature"] }).to_string()
}

#[tokio::test]
async fn bots_have_to_work_for_it() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let other = h.create_app(default_settings()).await;
    for app in [&app, &other] {
        assert_eq!(
            change(&h, app, json!({ "bot_protection": true })).await.0,
            200
        );
    }
    let puzzle = |app: &TestApp| {
        let request = h
            .browser(app)
            .client
            .get(format!("{}/challenge", app.origin));
        async move { request.send().await.unwrap().json::<Value>().await.unwrap() }
    };
    let ask = || json!({ "email": address("pat") });
    assert_eq!(step(&h, &app, "code", ask(), &[]).await.0, 400);
    let proof = solve(&puzzle(&app).await);
    let header = [("x-multivrs-proof", &*proof)];
    assert_eq!(step(&h, &app, "code", ask(), &header).await.0, 200);
    assert_eq!(step(&h, &app, "code", ask(), &header).await.0, 400, "used");
    // One solved for another app, or changed after it was signed.
    let foreign = solve(&puzzle(&other).await);
    let header = [("x-multivrs-proof", &*foreign)];
    assert_eq!(step(&h, &app, "code", ask(), &header).await.0, 400);
    let mut later: Value = serde_json::from_str(&solve(&puzzle(&app).await)).unwrap();
    later["salt"] = json!(text(&later, "salt").replacen('.', ".9", 1));
    let later = later.to_string();
    let header = [("x-multivrs-proof", &*later)];
    assert_eq!(step(&h, &app, "code", ask(), &header).await.0, 400);

    // The hosted form carries it in a field.
    let browser = h.browser(&app);
    let page = browser.get("/sign-in").await;
    assert!(page.body.contains("data-proof"));
    let (csrf, pat) = (page.csrf(), address("pat"));
    let form = [("csrf", &*csrf), ("email", &*pat)];
    let refused = browser.post("/sign-in/code", &form).await;
    assert_ne!(refused.path(), "/sign-in/code");
    let proof = solve(&puzzle(&app).await);
    let form = [("csrf", &*csrf), ("email", &*pat), ("proof", &*proof)];
    let page = browser.post("/sign-in/code", &form).await;
    assert_eq!(page.path(), "/sign-in/code", "{}", page.body);
}

#[tokio::test]
async fn tokens_carry_what_the_app_adds() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (status, _) = change(&h, &app, json!({ "claims": { "sub": "x" } })).await;
    assert_eq!(status, 400);
    let settings = json!({
        "claims": { "role": "{{user.public_metadata.role}}", "hello": "Hi {{user.name}}" },
        "token_templates": [{ "name": "db", "audience": "my-db", "seconds": 60, "claims": { "mail": "{{user.email}}" } }],
    });
    let (status, body) = change(&h, &app, settings).await;
    assert_eq!(status, 200, "{body}");
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    sqlx::query("UPDATE users SET public_metadata = '{\"role\":\"admin\"}' WHERE email = $1")
        .bind(&pat)
        .execute(&h.db)
        .await
        .unwrap();
    let password = json!({ "identifier": pat, "password": PASSWORD });
    let (_, body) = step(&h, &app, "password", password, &[]).await;
    let mine = claims(&body["access_token"]);
    assert_eq!(
        (&mine["role"], &mine["hello"]),
        (&json!("admin"), &json!("Hi Pat"))
    );

    let ask = |name: &str, token: String| {
        let url = format!("{}/v1/flow/tokens/{name}", app.origin);
        let request = h.browser(&app).client.post(url).bearer_auth(token);
        async move { request.send().await.unwrap() }
    };
    let access = text(&body, "access_token").to_string();
    assert_eq!(ask("nope", access.clone()).await.status(), 404);
    let made: Value = ask("db", access.clone()).await.json().await.unwrap();
    let theirs = claims(&made["token"]);
    assert_eq!(
        (&theirs["aud"], &theirs["mail"]),
        (&json!("my-db"), &json!(pat))
    );
    assert_eq!(theirs["sub"], mine["sub"]);
    // It's for the other service, so it's no way into this one.
    let theirs = text(&made, "token").to_string();
    assert_eq!(ask("db", theirs).await.status(), 401);
}

#[tokio::test]
async fn a_server_signs_someone_in_with_a_link() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = address("pat");
    h.browser(&app).register(&h.inbox, &pat, PASSWORD).await;
    let id: String = sqlx::query_scalar("SELECT id FROM users WHERE email = $1")
        .bind(&pat)
        .fetch_one(&h.db)
        .await
        .unwrap();
    let make = |body: Value| {
        let url = format!("{}/v1/users/{id}/sign-in-tokens", app.origin);
        let client = h.browser(&app).client;
        let request = client.post(url).bearer_auth(&app.secret_key).json(&body);
        async move {
            let sent = request.send().await.unwrap();
            (sent.status().as_u16(), sent.json::<Value>().await.unwrap())
        }
    };
    let away = json!({ "return_to": "https://elsewhere.example/" });
    assert_eq!(make(away).await.0, 400);
    let (status, made) = make(json!({ "expires_in_minutes": 5 })).await;
    assert_eq!(status, 200, "{made}");
    let path = text(&made, "url").strip_prefix(&*app.origin).unwrap();

    // Opening it only asks; a mail scanner would use it up otherwise.
    let browser = h.browser(&app);
    browser.get(path).await;
    let page = browser.get(path).await;
    assert!(page.body.contains(&pat), "{}", page.body);
    let form = [("csrf", &*page.csrf()), ("token", text(&made, "token"))];
    let page = browser.post("/sign-in/link", &form).await;
    assert_eq!(page.path(), "/account", "{}", page.body);

    // Once, there or here.
    let used = json!({ "token": made["token"] });
    assert_eq!(step(&h, &app, "token", used, &[]).await.0, 400);
    let (_, made) = make(json!({})).await;
    let fresh = json!({ "token": made["token"] });
    let (status, body) = step(&h, &app, "token", fresh, &[]).await;
    assert_eq!((status, &body["status"]), (200, &json!("signed_in")));
}

#[tokio::test]
async fn googles_own_prompt() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let made = std::process::Command::new("openssl")
        .args(["genrsa", "-traditional", "2048"])
        .output()
        .expect("openssl");
    let der: String = String::from_utf8(made.stdout).unwrap();
    let der: String = der.lines().filter(|line| !line.starts_with('-')).collect();
    let der = base64::engine::general_purpose::STANDARD
        .decode(der)
        .unwrap();
    let key = ring::rsa::KeyPair::from_der(&der).unwrap();
    let public: ring::rsa::PublicKeyComponents<Vec<u8>> = key.public().into();
    let part = |bytes: &[u8]| URL_SAFE_NO_PAD.encode(bytes);
    let certs = json!({ "keys": [{ "kid": "k1", "n": part(&public.n), "e": part(&public.e) }] });
    h.fake.set_next("google-certs", certs);
    let sign = |claims: Value| {
        let head = part(
            json!({ "alg": "RS256", "kid": "k1" })
                .to_string()
                .as_bytes(),
        );
        let signed = format!("{head}.{}", part(claims.to_string().as_bytes()));
        let mut signature = vec![0; key.public().modulus_len()];
        let rng = ring::rand::SystemRandom::new();
        let how = &ring::signature::RSA_PKCS1_SHA256;
        key.sign(how, &rng, signed.as_bytes(), &mut signature)
            .unwrap();
        json!({ "credential": format!("{signed}.{}", part(&signature)) })
    };
    let pat = address("pat");
    let now = chrono::Utc::now().timestamp();
    let good = json!({
        "iss": "https://accounts.google.com", "aud": "own-client", "sub": "g-1",
        "email": pat, "email_verified": true, "name": "Pat", "iat": now, "exp": now + 3600,
    });

    assert_eq!(
        step(&h, &app, "google", sign(good.clone()), &[]).await.0,
        400
    );
    let saved = json!({ "client_id": "own-client", "client_secret": DEV_SECRET });
    let path = format!("/apps/{}/providers/google", app.id);
    h.call_admin(Method::PUT, &path, Some(saved)).await;
    let on = json!({ "methods": { "google": true, "google_one_tap": true } });
    assert_eq!(change(&h, &app, on).await.0, 200);

    let (status, body) = step(&h, &app, "google", sign(good.clone()), &[]).await;
    assert_eq!(
        (status, &body["status"]),
        (200, &json!("signed_in")),
        "{body}"
    );
    for (name, value) in [
        ("aud", json!("someone-else")),
        ("iss", json!("https://evil.example")),
        ("exp", json!(now - 5)),
        ("iat", json!(now - 4000)),
    ] {
        let mut bad = good.clone();
        bad[name] = value;
        let (status, _) = step(&h, &app, "google", sign(bad), &[]).await;
        assert_eq!(status, 400, "{name}");
    }
    let mut forged = sign(good);
    let tail = text(&forged, "credential").rsplit_once('.').unwrap().0;
    forged["credential"] = json!(format!("{tail}.{}", part(&[7; 256])));
    assert_eq!(step(&h, &app, "google", forged, &[]).await.0, 400);
}
