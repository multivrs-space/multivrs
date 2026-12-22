//! End-to-end flows against real Postgres. Run with scripts/test-auth.sh.

mod support;

use multivrs_auth::{crypto, keys};
use serde_json::{Value, json};
use support::{ADMIN_TOKEN, Harness, REDIRECT, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn email(tag: &str) -> String {
    format!(
        "{tag}-{}@example.com",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    )
}

/// Start the OAuth code flow; returns the code from the redirect.
async fn authorize(
    browser: &support::Browser,
    app: &TestApp,
    challenge: &str,
    extra: &str,
) -> support::Page {
    browser
        .get(&format!(
            "/oauth/authorize?response_type=code&client_id={}&redirect_uri={}&state=st-1&code_challenge={challenge}\
             &code_challenge_method=S256&scope=openid%20email&nonce=n-1{extra}",
            app.id,
            urlencode(REDIRECT)
        ))
        .await
}

fn urlencode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

/// A plain client (no cookies) that reaches the app's domain.
fn app_client(app: &TestApp) -> reqwest::Client {
    let port: u16 = app.origin.rsplit(':').next().unwrap().parse().unwrap();
    reqwest::Client::builder()
        .resolve(
            &format!("{}.auth.localhost", app.slug),
            std::net::SocketAddr::from(([127, 0, 0, 1], port)),
        )
        .build()
        .unwrap()
}

async fn token(app: &TestApp, form: &[(&str, &str)]) -> (u16, Value) {
    let response = app_client(app)
        .post(format!("{}/oauth/token", app.origin))
        .form(form)
        .send()
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap())
}

async fn jwks(app: &TestApp) -> Value {
    app_client(app)
        .get(format!("{}/.well-known/jwks.json", app.origin))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

/// A token request the way a browser sends it, from a page on `origin`.
async fn browser_token(app: &TestApp, origin: &str, form: &[(&str, &str)]) -> (u16, Value) {
    let response = app_client(app)
        .post(format!("{}/oauth/token", app.origin))
        .header("origin", origin)
        .form(form)
        .send()
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap())
}

#[tokio::test]
async fn browsers_get_refresh_tokens_that_rotate_and_end_the_session_when_copied() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let browser = h.browser(&app);
    let site = "http://localhost:3000";

    // Only the app's own sites may call the token endpoint from a browser.
    let preflight = |origin: &'static str| {
        let client = app_client(&app);
        let url = format!("{}/oauth/token", app.origin);
        async move {
            client
                .request(reqwest::Method::OPTIONS, url)
                .header("origin", origin)
                .header("access-control-request-method", "POST")
                .header("access-control-request-headers", "content-type")
                .send()
                .await
                .unwrap()
        }
    };
    let ok = preflight("http://localhost:3000").await;
    assert_eq!(ok.status().as_u16(), 204);
    assert_eq!(
        ok.headers()["access-control-allow-origin"],
        "http://localhost:3000"
    );
    assert!(
        ok.headers()["access-control-allow-methods"]
            .to_str()
            .unwrap()
            .contains("POST")
    );
    let other = preflight("https://evil.example").await;
    assert!(other.headers().get("access-control-allow-origin").is_none());
    let keys = app_client(&app)
        .get(format!("{}/.well-known/jwks.json", app.origin))
        .header("origin", "https://anyone.example")
        .send()
        .await
        .unwrap();
    assert_eq!(keys.headers()["access-control-allow-origin"], "*");

    browser.register(&h.inbox, &email("sam"), PASSWORD).await;
    let verifier = crypto::random_token(32);
    let code = authorize(&browser, &app, &crypto::pkce_challenge(&verifier), "")
        .await
        .query("code")
        .unwrap();
    let (status, tokens) = browser_token(
        &app,
        site,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", REDIRECT),
            ("code_verifier", &verifier),
            ("client_id", &app.id),
        ],
    )
    .await;
    assert_eq!(status, 200, "{tokens}");
    let first = tokens["refresh_token"].as_str().unwrap().to_string();

    // Each refresh gives the next refresh token.
    let app = &app;
    let refresh = |token: String| async move {
        browser_token(
            app,
            site,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &token),
                ("client_id", &app.id),
            ],
        )
        .await
    };
    let (status, refreshed) = refresh(first.clone()).await;
    assert_eq!(status, 200, "{refreshed}");
    let second = refreshed["refresh_token"].as_str().unwrap().to_string();
    assert_ne!(second, first);
    let (status, refreshed) = refresh(second.clone()).await;
    assert_eq!(status, 200, "{refreshed}");
    let third = refreshed["refresh_token"].as_str().unwrap().to_string();

    // A spent token coming back means someone copied it: the session ends,
    // and the newest token stops working too.
    let (status, body) = refresh(first).await;
    assert_eq!(
        (status, body["error"].as_str()),
        (400, Some("invalid_grant"))
    );
    let (status, _) = refresh(third).await;
    assert_eq!(status, 400);
    assert_eq!(browser.get("/account").await.path(), "/sign-in");
}

#[tokio::test]
async fn password_sign_up_needs_a_verified_email_and_hides_who_exists() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = email("pat");

    let browser = h.browser(&app);
    let account = browser.register(&h.inbox, &pat, PASSWORD).await;
    assert!(account.body.contains(&pat) && account.body.contains("verified"));

    // Wrong password and unknown account read the same.
    let other = h.browser(&app);
    let wrong = other.sign_in(&pat, "not-the-password").await;
    let unknown = other.sign_in(&email("nobody"), "not-the-password").await;
    assert!(wrong.body.contains("Email or password is incorrect."));
    assert!(unknown.body.contains("Email or password is incorrect."));

    // Signing up again with a taken address looks like a fresh sign-up, and
    // the owner is told by email instead.
    let again = other.sign_up(&pat, "another-strong-pass-9").await;
    assert_eq!(again.path(), "/verify-email");
    assert!(
        h.inbox
            .to(&pat)
            .iter()
            .any(|m| m.subject().contains("already have"))
    );

    let signed_in = other.sign_in(&pat, PASSWORD).await;
    assert_eq!(signed_in.path(), "/account");
}

#[tokio::test]
async fn leaked_and_short_passwords_are_refused() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let browser = h.browser(&app);
    let leaked = browser.sign_up(&email("leak"), "password").await;
    assert!(leaked.body.contains("data breach"), "{}", leaked.body);
    let short = browser.sign_up(&email("short"), "abc").await;
    assert!(short.body.contains("at least 8"));
}

#[tokio::test]
async fn code_flow_issues_short_tokens_that_verify_and_refresh() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = email("pat");
    let browser = h.browser(&app);

    // Not signed in: authorize sends the user to sign in, then back.
    let verifier = crypto::random_token(32);
    let challenge = crypto::pkce_challenge(&verifier);
    let to_sign_in = authorize(&browser, &app, &challenge, "").await;
    assert_eq!(to_sign_in.path(), "/sign-in");
    browser.register(&h.inbox, &pat, PASSWORD).await;

    let redirect = authorize(&browser, &app, &challenge, "").await;
    assert!(redirect.url.starts_with(REDIRECT), "{redirect:?}");
    assert_eq!(redirect.query("state").as_deref(), Some("st-1"));
    let code = redirect.query("code").unwrap();

    // A wrong verifier is refused, and the code is spent all the same.
    let (status, body) = token(
        &app,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", REDIRECT),
            (
                "code_verifier",
                "wrong-verifier-wrong-verifier-wrong-verifier",
            ),
            ("client_id", &app.id),
        ],
    )
    .await;
    assert_eq!(
        (status, body["error"].as_str()),
        (400, Some("invalid_grant"))
    );

    let redirect = authorize(&browser, &app, &challenge, "").await;
    let code = redirect.query("code").unwrap();
    let (status, tokens) = token(
        &app,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", REDIRECT),
            ("code_verifier", &verifier),
            ("client_id", &app.id),
        ],
    )
    .await;
    assert_eq!(status, 200, "{tokens}");
    assert_eq!(tokens["expires_in"], 60);

    let keys_doc = jwks(&app).await;
    let claims = keys::verify(tokens["access_token"].as_str().unwrap(), &keys_doc).unwrap();
    assert_eq!(claims["aud"], json!(app.id));
    assert_eq!(claims["iss"], json!(app.origin));
    assert!(claims["sub"].as_str().unwrap().starts_with("user_"));
    assert_eq!(
        claims["exp"].as_i64().unwrap() - claims["iat"].as_i64().unwrap(),
        60
    );
    let id_token = keys::verify(tokens["id_token"].as_str().unwrap(), &keys_doc).unwrap();
    assert_eq!(
        (id_token["nonce"].as_str(), id_token["email"].as_str()),
        (Some("n-1"), Some(pat.as_str()))
    );

    // Userinfo with the access token.
    let info: Value = browser
        .client
        .get(format!("{}/oauth/userinfo", app.origin))
        .bearer_auth(tokens["access_token"].as_str().unwrap())
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(info["email"], json!(pat));

    // Refresh gives a new access token for the same session.
    let refresh = tokens["refresh_token"].as_str().unwrap();
    let (status, refreshed) = token(
        &app,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
            ("client_id", &app.id),
        ],
    )
    .await;
    assert_eq!(status, 200, "{refreshed}");
    let again = keys::verify(refreshed["access_token"].as_str().unwrap(), &keys_doc).unwrap();
    assert_eq!(again["sid"], claims["sid"]);
    // Tokens swapped from a server keep working: no new refresh token.
    assert!(refreshed.get("refresh_token").is_none(), "{refreshed}");

    // Replaying a used code ends that session: refresh stops working.
    let (status, _) = token(
        &app,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", REDIRECT),
            ("code_verifier", &verifier),
            ("client_id", &app.id),
        ],
    )
    .await;
    assert_eq!(status, 400);
    let (status, _) = token(
        &app,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
            ("client_id", &app.id),
        ],
    )
    .await;
    assert_eq!(status, 400);
    assert_eq!(browser.get("/account").await.path(), "/sign-in");
}

#[tokio::test]
async fn unknown_return_addresses_and_other_apps_secrets_are_refused() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let other = h.create_app(default_settings()).await;
    let browser = h.browser(&app);

    let page = browser
        .get(&format!(
            "/oauth/authorize?response_type=code&client_id={}&redirect_uri={}&state=x&code_challenge=abc&code_challenge_method=S256",
            app.id,
            urlencode("https://evil.example/steal")
        ))
        .await;
    assert_eq!(page.status, 400);
    assert!(page.body.contains("has not allowed"));

    // Another app's secret key is not a client credential for this app.
    let (status, body) = token(
        &app,
        &[
            ("grant_type", "authorization_code"),
            ("code", "ac_x"),
            ("redirect_uri", REDIRECT),
            ("client_id", &app.id),
            ("client_secret", &other.secret_key),
        ],
    )
    .await;
    assert_eq!(
        (status, body["error"].as_str()),
        (401, Some("invalid_client"))
    );

    // Open redirects after sign-in are flattened to this domain.
    let pat = email("pat");
    browser.register(&h.inbox, &pat, PASSWORD).await;
    let page = browser.get("/sign-in?return_to=//evil.example").await;
    assert_eq!(page.path(), "/account");
}

#[tokio::test]
async fn server_api_is_scoped_to_its_own_app() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let other = h.create_app(default_settings()).await;
    let browser = h.browser(&app);
    let pat = email("pat");
    browser.register(&h.inbox, &pat, PASSWORD).await;

    let api = reqwest::Client::new();
    let base = format!("http://{}", h.addr);
    let list: Value = api
        .get(format!("{base}/v1/users"))
        .bearer_auth(&app.secret_key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list["total"], 1);
    let user_id = list["data"][0]["id"].as_str().unwrap().to_string();
    assert!(list["data"][0].get("app_id").is_none());

    let foreign = api
        .get(format!("{base}/v1/users/{user_id}"))
        .bearer_auth(&other.secret_key)
        .send()
        .await
        .unwrap();
    assert_eq!(foreign.status(), 404);
    let theirs: Value = api
        .get(format!("{base}/v1/users"))
        .bearer_auth(&other.secret_key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(theirs["total"], 0);
    let publishable = api
        .get(format!("{base}/v1/users"))
        .bearer_auth(&app.publishable_key)
        .send()
        .await
        .unwrap();
    assert_eq!(publishable.status(), 401);

    // Metadata round trip.
    let patched: Value = api
        .patch(format!("{base}/v1/users/{user_id}"))
        .bearer_auth(&app.secret_key)
        .json(&json!({ "public_metadata": { "plan": "pro" } }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(patched["public_metadata"]["plan"], "pro");

    // Revoking the session from the server signs the browser out.
    let sessions: Value = api
        .get(format!("{base}/v1/users/{user_id}/sessions"))
        .bearer_auth(&app.secret_key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let session_id = sessions["data"][0]["id"].as_str().unwrap();
    let revoked = api
        .post(format!("{base}/v1/sessions/{session_id}/revoke"))
        .bearer_auth(&app.secret_key)
        .send()
        .await
        .unwrap();
    assert_eq!(revoked.status(), 204);
    assert_eq!(browser.get("/account").await.path(), "/sign-in");
}

#[tokio::test]
async fn email_codes_sign_in_and_restricted_mode_holds() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let browser = h.browser(&app);

    let newcomer = email("new");
    let page = browser.sign_in_with_code(&h.inbox, &newcomer).await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    assert!(page.body.contains("verified"));

    let mut settings = default_settings();
    settings["restrictions"] = json!({ "mode": "restricted", "allowlist": ["@team.dev"] });
    h.put_settings(&app, settings).await;

    let outsider = h.browser(&app);
    let refused = outsider.sign_in_with_code(&h.inbox, &email("out")).await;
    assert!(refused.body.contains("invitation-only"), "{}", refused.body);
    let member = format!(
        "sam-{}@team.dev",
        &uuid::Uuid::new_v4().simple().to_string()[..6]
    );
    let allowed = outsider.sign_in_with_code(&h.inbox, &member).await;
    assert_eq!(allowed.path(), "/account");

    // Five wrong codes and the code is gone.
    let third = h.browser(&app);
    let page = third.get("/sign-in?fresh=1").await;
    let page = third
        .post(
            "/sign-in/code",
            &[("csrf", &page.csrf()), ("email", &newcomer)],
        )
        .await;
    let real = h.inbox.code(&newcomer, "sign-in").await;
    let wrong = if real == "000000" { "111111" } else { "000000" };
    for _ in 0..5 {
        third
            .post(
                "/sign-in/code/verify",
                &[
                    ("csrf", &page.csrf()),
                    ("email", &newcomer),
                    ("code", wrong),
                ],
            )
            .await;
    }
    let late = third
        .post(
            "/sign-in/code/verify",
            &[
                ("csrf", &page.csrf()),
                ("email", &newcomer),
                ("code", &real),
            ],
        )
        .await;
    assert_eq!(late.path(), "/sign-in/code");
    assert!(late.body.contains("expired or been used too many times"));
}

#[tokio::test]
async fn an_unverified_sign_up_cannot_hold_someone_elses_address() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let victim = email("victim");

    // Someone types the victim's address and never verifies it.
    let attacker = h.browser(&app);
    let page = attacker.sign_up(&victim, "attacker-chosen-pass").await;
    assert_eq!(page.path(), "/verify-email");
    assert_eq!(
        attacker
            .sign_in(&victim, "attacker-chosen-pass")
            .await
            .path(),
        "/verify-email"
    );

    // The real owner signs in with a code; the earlier password is gone.
    let owner = h.browser(&app);
    assert_eq!(
        owner.sign_in_with_code(&h.inbox, &victim).await.path(),
        "/account"
    );
    let after = attacker.sign_in(&victim, "attacker-chosen-pass").await;
    assert!(
        after.body.contains("Email or password is incorrect."),
        "{}",
        after.body
    );
}

#[tokio::test]
async fn password_reset_signs_out_everywhere() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = email("pat");
    let laptop = h.browser(&app);
    laptop.register(&h.inbox, &pat, PASSWORD).await;

    let phone = h.browser(&app);
    let page = phone.get("/forgot-password").await;
    let page = phone
        .post(
            "/forgot-password",
            &[("csrf", &page.csrf()), ("email", &pat)],
        )
        .await;
    assert_eq!(page.path(), "/reset-password");
    let code = h.inbox.code(&pat, "reset").await;
    let done = phone
        .post(
            "/reset-password",
            &[
                ("csrf", &page.csrf()),
                ("email", &pat),
                ("code", &code),
                ("password", "brand-new-pass-77"),
            ],
        )
        .await;
    assert_eq!(done.path(), "/account");

    assert_eq!(laptop.get("/account").await.path(), "/sign-in");
    assert_eq!(phone.sign_in(&pat, PASSWORD).await.path(), "/sign-in");
    assert_eq!(
        phone.sign_in(&pat, "brand-new-pass-77").await.path(),
        "/account"
    );

    // Unknown addresses get the same page and no email.
    let ghost = email("ghost");
    let page = phone.get("/forgot-password").await;
    let page = phone
        .post(
            "/forgot-password",
            &[("csrf", &page.csrf()), ("email", &ghost)],
        )
        .await;
    assert_eq!(page.path(), "/reset-password");
    assert!(h.inbox.to(&ghost).is_empty());
}

#[tokio::test]
async fn google_and_github_create_and_link_accounts() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = email("pat");
    let first = h.browser(&app);
    first.register(&h.inbox, &pat, PASSWORD).await;

    // Google with the same verified address joins the existing account.
    h.fake.set_next(
        "google",
        json!({ "sub": "g-1", "email": pat, "email_verified": true, "name": "Pat G" }),
    );
    let browser = h.browser(&app);
    let page = browser.get("/oauth/google/start?return_to=/account").await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    assert!(page.body.contains("Google") && page.body.contains(&pat));

    // GitHub with a new address makes a new user, using the primary verified email.
    let sam = email("sam");
    h.fake.set_next(
        "github",
        json!({
            "user": { "id": 42, "login": "sam", "name": null, "avatar_url": "https://example.com/a.png" },
            "emails": [
                { "email": "old@example.com", "primary": false, "verified": true },
                { "email": sam, "primary": true, "verified": true }
            ]
        }),
    );
    let other = h.browser(&app);
    let page = other.get("/oauth/github/start?return_to=/account").await;
    assert!(page.body.contains(&sam), "{}", page.body);

    let api = reqwest::Client::new();
    let list: Value = api
        .get(format!("http://{}/v1/users", h.addr))
        .bearer_auth(&app.secret_key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list["total"], 2);

    // An unverified provider email is not enough to sign in: it takes a code.
    h.fake.set_next(
        "google",
        json!({ "sub": "g-2", "email": email("x"), "email_verified": false }),
    );
    let page = h
        .browser(&app)
        .get("/oauth/google/start?return_to=/account")
        .await;
    assert_eq!(page.path(), "/sign-in/email");
    assert!(page.body.contains("share a verified email address"));

    // A callback only finishes in the browser that started it, and only once.
    h.fake.set_next(
        "google",
        json!({ "sub": "g-1", "email": pat, "email_verified": true }),
    );
    let starter = h.browser(&app);
    let response = starter
        .client
        .get(format!("{}/oauth/google/start", app.origin))
        .send()
        .await
        .unwrap();
    let to_provider = response.headers()["location"].to_str().unwrap().to_string();
    let back = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
        .get(&to_provider)
        .send()
        .await
        .unwrap();
    let callback = back.headers()["location"].to_str().unwrap().to_string();
    let stranger = h.browser(&app).get(&callback).await;
    assert_eq!(stranger.path(), "/sign-in");
    assert!(stranger.body.contains("interrupted"), "{}", stranger.body);
    assert_eq!(starter.get(&callback).await.path(), "/account");
}

#[tokio::test]
async fn rotating_keys_keeps_existing_tokens_valid() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let browser = h.browser(&app);
    browser.register(&h.inbox, &email("pat"), PASSWORD).await;

    let verifier = crypto::random_token(32);
    let redirect = authorize(&browser, &app, &crypto::pkce_challenge(&verifier), "").await;
    let (_, tokens) = token(
        &app,
        &[
            ("grant_type", "authorization_code"),
            ("code", &redirect.query("code").unwrap()),
            ("redirect_uri", REDIRECT),
            ("code_verifier", &verifier),
            ("client_id", &app.id),
        ],
    )
    .await;
    let before = jwks(&app).await;
    assert_eq!(
        before["keys"].as_array().unwrap().len(),
        2,
        "current and next are published"
    );

    let rotated: Value = reqwest::Client::new()
        .post(format!(
            "http://{}/admin/apps/{}/signing-keys/rotate",
            h.addr, app.id
        ))
        .bearer_auth(ADMIN_TOKEN)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let after = jwks(&app).await;
    assert_eq!(
        after["keys"].as_array().unwrap().len(),
        3,
        "retiring, current and next"
    );
    // The promoted key was already published before rotation.
    assert!(
        before["keys"]
            .as_array()
            .unwrap()
            .iter()
            .any(|k| k["kid"] == rotated["current_kid"])
    );
    keys::verify(tokens["access_token"].as_str().unwrap(), &after)
        .expect("old token still verifies");

    let (_, refreshed) = token(
        &app,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", tokens["refresh_token"].as_str().unwrap()),
            ("client_id", &app.id),
        ],
    )
    .await;
    let header: Value = serde_json::from_slice(&base64_url(
        refreshed["access_token"]
            .as_str()
            .unwrap()
            .split('.')
            .next()
            .unwrap(),
    ))
    .unwrap();
    assert_eq!(header["kid"], rotated["current_kid"]);
}

fn base64_url(value: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(value)
        .unwrap()
}

#[tokio::test]
async fn forms_without_the_csrf_cookie_are_refused_and_admin_needs_its_token() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let browser = h.browser(&app);
    let page = browser
        .post(
            "/sign-in",
            &[("csrf", "forged"), ("email", "a@b.co"), ("password", "x")],
        )
        .await;
    assert_eq!(page.status, 403);

    let denied = reqwest::Client::new()
        .post(format!("http://{}/admin/apps", h.addr))
        .bearer_auth("wrong-token")
        .json(&json!({ "name": "x", "slug": "xyz", "owner_account": "a" }))
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), 401);

    let missing = reqwest::Client::builder()
        .resolve("nope.auth.localhost", h.addr)
        .build()
        .unwrap()
        .get(format!("http://nope.auth.localhost:{}/sign-in", h.port))
        .send()
        .await
        .unwrap();
    assert_eq!(missing.status(), 404);
}

#[tokio::test]
async fn account_page_changes_password_and_unlinks_safely() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = email("pat");
    let laptop = h.browser(&app);
    laptop.register(&h.inbox, &pat, PASSWORD).await;
    let phone = h.browser(&app);
    assert_eq!(phone.sign_in(&pat, PASSWORD).await.path(), "/account");

    let page = laptop.get("/account").await;
    let wrong = laptop
        .post(
            "/account/password",
            &[
                ("csrf", &page.csrf()),
                ("current_password", "nope"),
                ("new_password", "fresh-password-88"),
            ],
        )
        .await;
    assert!(wrong.body.contains("current password is incorrect"));
    let done = laptop
        .post(
            "/account/password",
            &[
                ("csrf", &page.csrf()),
                ("current_password", PASSWORD),
                ("new_password", "fresh-password-88"),
            ],
        )
        .await;
    assert!(done.body.contains("Other devices were signed out"));
    assert_eq!(phone.get("/account").await.path(), "/sign-in");

    // Link GitHub, then unlink it: the password is still a way in.
    let mut settings = default_settings();
    settings["methods"]["email_code"] = json!(false);
    h.put_settings(&app, settings).await;
    h.fake.set_next("github", json!({ "user": { "id": 7, "login": "pat" }, "emails": [{ "email": pat, "primary": true, "verified": true }] }));
    let linked = laptop
        .get("/oauth/github/start?link=1&return_to=/account")
        .await;
    assert!(linked.body.contains("GitHub is linked"), "{}", linked.body);
    let marker = "/account/identities/";
    let start = linked.body.find(marker).unwrap() + marker.len();
    let identity = &linked.body[start..start + linked.body[start..].find('/').unwrap()];
    let unlinked = laptop
        .post(
            &format!("/account/identities/{identity}/unlink"),
            &[("csrf", &linked.csrf())],
        )
        .await;
    assert!(unlinked.body.contains("Unlinked"), "{}", unlinked.body);

    // A GitHub-only user with email codes off can't remove their only way in.
    let sam = email("sam");
    h.fake.set_next("github", json!({ "user": { "id": 8, "login": "sam" }, "emails": [{ "email": sam, "primary": true, "verified": true }] }));
    let other = h.browser(&app);
    let page = other.get("/oauth/github/start?return_to=/account").await;
    let start = page.body.find(marker).unwrap() + marker.len();
    let only = &page.body[start..start + page.body[start..].find('/').unwrap()];
    let refused = other
        .post(
            &format!("/account/identities/{only}/unlink"),
            &[("csrf", &page.csrf())],
        )
        .await;
    assert!(
        refused.body.contains("at least one other way"),
        "{}",
        refused.body
    );

    let deleted = laptop
        .post(
            "/account/delete",
            &[("csrf", &unlinked.csrf()), ("confirm", "DELETE")],
        )
        .await;
    assert_eq!(deleted.path(), "/sign-in");
    assert_eq!(
        laptop.sign_in(&pat, "fresh-password-88").await.path(),
        "/sign-in"
    );
}

#[tokio::test]
async fn dashboard_manages_users_without_crossing_apps() {
    use reqwest::Method;
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let other = h.create_app(default_settings()).await;
    let pat = email("pat_x");
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;
    browser.sign_in(&pat, "not-the-password").await;

    let users = format!("/apps/{}/users", app.id);
    // `_` matches itself, not any character.
    let (_, found) = h
        .call_admin(Method::GET, &format!("{users}?query=PAT_X"), None)
        .await;
    assert_eq!(found["total"], 1);
    let (_, none) = h
        .call_admin(Method::GET, &format!("{users}?query=pat%25x"), None)
        .await;
    assert_eq!(none["total"], 0);
    let user_id = found["data"][0]["id"].as_str().unwrap().to_string();

    let user = format!("{users}/{user_id}");
    let foreign = format!("/apps/{}/users/{user_id}", other.id);
    assert_eq!(h.call_admin(Method::GET, &foreign, None).await.0, 404);
    assert_eq!(h.call_admin(Method::DELETE, &foreign, None).await.0, 404);
    let ban = json!({ "banned": true });
    let foreign_ban = h
        .call_admin(Method::PUT, &format!("{foreign}/banned"), Some(ban.clone()))
        .await;
    assert_eq!(foreign_ban.0, 404);

    let (_, detail) = h.call_admin(Method::GET, &user, None).await;
    assert_eq!(detail["sessions"].as_array().unwrap().len(), 1);
    assert!(!detail.to_string().contains("argon2"), "no hashes leave");

    // A ban signs them out and keeps them out; lifting it lets them back in.
    assert_eq!(browser.get("/account").await.path(), "/account");
    let banned = h
        .call_admin(Method::PUT, &format!("{user}/banned"), Some(ban))
        .await;
    assert_eq!(banned.0, 204);
    assert_eq!(browser.get("/account").await.path(), "/sign-in");
    assert_ne!(browser.sign_in(&pat, PASSWORD).await.path(), "/account");
    h.call_admin(
        Method::PUT,
        &format!("{user}/banned"),
        Some(json!({ "banned": false })),
    )
    .await;
    assert_eq!(browser.sign_in(&pat, PASSWORD).await.path(), "/account");

    let (_, out) = h
        .call_admin(Method::POST, &format!("{user}/sign-out"), None)
        .await;
    assert_eq!(out["revoked"], 1);
    assert_eq!(browser.get("/account").await.path(), "/sign-in");

    let (_, overview) = h
        .call_admin(Method::GET, &format!("/apps/{}/overview", app.id), None)
        .await;
    assert_eq!(overview["users"]["total"], 1);
    let days = overview["periods"].as_array().unwrap();
    assert_eq!(days.len(), 30);
    assert_eq!(days[29]["sign_ups"], 1);
    assert_eq!(days[29]["sign_ins"], 2);
    assert!(days[29]["failures"].as_i64().unwrap() >= 1);

    // Dashboard actions are logged with who did them, page by page.
    let logs = format!("/apps/{}/logs", app.id);
    let (_, page) = h
        .call_admin(Method::GET, &format!("{logs}?kind=dashboard&limit=2"), None)
        .await;
    assert_eq!(page["data"][0]["action"], "session.revoked_all");
    assert_eq!(page["data"][0]["data"]["actor"], "person_1");
    assert_eq!(page["data"][0]["email"], pat);
    let next = page["next"].as_i64().unwrap();
    let (_, older) = h
        .call_admin(
            Method::GET,
            &format!("{logs}?kind=dashboard&before={next}"),
            None,
        )
        .await;
    assert_eq!(older["data"][0]["action"], "user.banned");
    assert!(older["next"].is_null());
    let (_, failures) = h
        .call_admin(Method::GET, &format!("{logs}?kind=failures"), None)
        .await;
    assert!(
        failures["data"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["action"] == "sign_in.failed")
    );
    let (_, theirs) = h
        .call_admin(Method::GET, &format!("/apps/{}/logs", other.id), None)
        .await;
    assert_eq!(
        theirs["data"].as_array().unwrap().len(),
        4,
        "only setting it up: created, two providers, settings"
    );

    assert_eq!(h.call_admin(Method::DELETE, &user, None).await.0, 204);
    assert_eq!(h.call_admin(Method::GET, &user, None).await.0, 404);
}

#[tokio::test]
async fn dashboard_manages_apps_and_merges_settings() {
    use reqwest::Method;
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let path = format!("/apps/{}", app.id);

    // Two cards saved at once both stick, and the rest is untouched.
    let settings = format!("{path}/settings");
    let (a, b) = tokio::join!(
        h.call_admin(
            Method::PATCH,
            &settings,
            Some(json!({ "branding": { "primary_color": "#0f766e" } })),
        ),
        h.call_admin(
            Method::PATCH,
            &settings,
            Some(json!({ "methods": { "github": false } })),
        )
    );
    assert_eq!((a.0, b.0), (200, 200));
    let (_, got) = h.call_admin(Method::GET, &path, None).await;
    let saved = &got["app"]["settings"];
    assert_eq!(saved["branding"]["primary_color"], "#0f766e");
    assert_eq!(saved["methods"]["github"], false);
    assert_eq!(saved["methods"]["google"], true);
    assert_eq!(saved["allowed_redirect_urls"][0], REDIRECT);
    assert_eq!(got["providers"]["google"]["client_id"], "own-client");

    for (patch, code) in [
        (
            json!({ "methods": { "password": false, "email_code": false, "google": false } }),
            "no_methods",
        ),
        (
            json!({ "allowed_redirect_urls": ["http://evil.test/cb"] }),
            "invalid_redirect_url",
        ),
        (
            json!({ "session": { "max_days": "ten" } }),
            "invalid_settings",
        ),
    ] {
        let (status, body) = h.call_admin(Method::PATCH, &settings, Some(patch)).await;
        assert_eq!(status, 400);
        assert_eq!(body["error"]["code"], code);
    }

    // Own credentials are listed by client id only, never the secret.
    let provider = format!("{path}/providers/google");
    let saved = h
        .call_admin(
            Method::PUT,
            &provider,
            Some(json!({ "client_id": "mine", "client_secret": "hush-hush" })),
        )
        .await;
    assert_eq!(saved.0, 204);
    let (_, got) = h.call_admin(Method::GET, &path, None).await;
    assert_eq!(got["providers"]["google"]["source"], "own");
    assert_eq!(got["providers"]["google"]["client_id"], "mine");
    assert!(!got.to_string().contains("hush-hush"));
    h.call_admin(Method::DELETE, &provider, None).await;

    // A new key works beside the old one until the old one is revoked.
    let (_, key) = h
        .call_admin(Method::POST, &format!("{path}/keys/secret"), None)
        .await;
    let (_, keys) = h
        .call_admin(Method::GET, &format!("{path}/keys"), None)
        .await;
    let old = keys["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["kind"] == "secret")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    h.call_admin(Method::POST, &format!("{path}/keys/{old}/revoke"), None)
        .await;
    for (key, status) in [
        (app.secret_key.as_str(), 401),
        (key["secret_key"].as_str().unwrap(), 200),
    ] {
        let response = reqwest::Client::new()
            .get(format!("http://{}/v1/users", h.addr))
            .bearer_auth(key)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), status);
    }

    // Rename and link leave each other alone; deleting takes the address down.
    h.call_admin(Method::PATCH, &path, Some(json!({ "project_id": "prj_1" })))
        .await;
    h.call_admin(Method::PATCH, &path, Some(json!({ "name": "Renamed" })))
        .await;
    let (_, list) = h
        .call_admin(Method::GET, "/apps?owner=acct_test", None)
        .await;
    let row = list["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == app.id.as_str())
        .unwrap();
    assert_eq!(row["name"], "Renamed");
    assert_eq!(row["project_id"], "prj_1");
    let (_, strangers) = h.call_admin(Method::GET, "/apps?owner=acct", None).await;
    assert_eq!(strangers["data"], json!([]));
    assert_eq!(h.call_admin(Method::GET, "/apps", None).await.0, 400);

    assert_eq!(h.call_admin(Method::DELETE, &path, None).await.0, 204);
    assert_eq!(h.browser(&app).get("/sign-in").await.status, 404);

    let taken = h
        .call_admin(
            Method::POST,
            "/apps",
            Some(json!({ "name": "x", "slug": "multivrs", "owner_account": "a" })),
        )
        .await;
    assert_eq!(taken.1["error"]["code"], "invalid_slug");
}

/// Ask to move the signed-in account to `new`.
async fn ask_to_change_email(
    browser: &support::Browser,
    new: &str,
    password: Option<&str>,
) -> support::Page {
    let page = browser.get("/account").await;
    let csrf = page.csrf();
    let mut form = vec![("csrf", csrf.as_str()), ("email", new)];
    if let Some(password) = password {
        form.push(("current_password", password));
    }
    browser.post("/account/email", &form).await
}

async fn enter_change_code(browser: &support::Browser, new: &str, code: &str) -> support::Page {
    let csrf = browser.get("/account").await.csrf();
    browser
        .post(
            "/account/email/verify",
            &[("csrf", &csrf), ("email", new), ("code", code)],
        )
        .await
}

#[tokio::test]
async fn changing_email_needs_the_password_and_a_code_from_the_new_address() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (old, new) = (email("old"), email("new"));
    let laptop = h.browser(&app);
    laptop.register(&h.inbox, &old, PASSWORD).await;
    let phone = h.browser(&app);
    assert_eq!(phone.sign_in(&old, PASSWORD).await.path(), "/account");

    let refused = ask_to_change_email(&laptop, &new, Some("nope")).await;
    assert!(refused.body.contains("current password is incorrect"));
    let refused = ask_to_change_email(&laptop, &new, None).await;
    assert!(refused.body.contains("current password is incorrect"));
    let same = ask_to_change_email(&laptop, &old, Some(PASSWORD)).await;
    assert!(same.body.contains("already your email address"));
    let disposable = ask_to_change_email(&laptop, "pat@mailinator.com", Some(PASSWORD)).await;
    assert!(
        disposable.body.contains("accept that email address"),
        "{}",
        disposable.body
    );
    assert!(h.inbox.to(&new).is_empty(), "no code before the password");

    // Asking changes nothing until the code comes back.
    let asked = ask_to_change_email(&laptop, &new, Some(PASSWORD)).await;
    assert_eq!(asked.path(), "/account/email");
    assert!(asked.body.contains(&new));
    assert!(laptop.get("/account").await.body.contains(&old));
    let code = h.inbox.code(&new, "email change").await;

    // The code is only good for the person who asked.
    let stranger = h.browser(&app);
    stranger
        .register(&h.inbox, &email("stranger"), PASSWORD)
        .await;
    let stolen = enter_change_code(&stranger, &new, &code).await;
    assert!(stolen.body.contains("expired"), "{}", stolen.body);

    let wrong = if code == "000000" { "000001" } else { "000000" };
    let missed = enter_change_code(&laptop, &new, wrong).await;
    assert!(missed.body.contains("incorrect"), "{}", missed.body);
    let done = enter_change_code(&laptop, &new, &code).await;
    assert_eq!(done.path(), "/account");
    assert!(done.body.contains("Email changed") && done.body.contains(&new));
    assert!(!done.body.contains(&old));

    // Other devices are out, the old address is told, and only the new one works.
    assert_eq!(phone.get("/account").await.path(), "/sign-in");
    assert!(
        h.inbox
            .to(&old)
            .iter()
            .any(|m| m.subject().contains("was changed"))
    );
    let before = phone.sign_in(&old, PASSWORD).await;
    assert!(before.body.contains("Email or password is incorrect."));
    assert_eq!(phone.sign_in(&new, PASSWORD).await.path(), "/account");
    let again = enter_change_code(&laptop, &new, &code).await;
    assert!(again.body.contains("expired"), "a code works once");
}

#[tokio::test]
async fn changing_to_a_taken_address_looks_the_same_and_tells_its_owner() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (pat, sam, free) = (email("pat"), email("sam"), email("free"));
    h.browser(&app).register(&h.inbox, &sam, PASSWORD).await;
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;

    let taken = ask_to_change_email(&browser, &sam, Some(PASSWORD)).await;
    let open = ask_to_change_email(&browser, &free, Some(PASSWORD)).await;
    let blank = |page: &support::Page, address: &str| {
        page.body
            .replace(address, "ADDRESS")
            .replace(&address.replace('@', "&#64;"), "ADDRESS")
    };
    assert_eq!(taken.path(), open.path());
    assert_eq!(blank(&taken, &sam), blank(&open, &free));
    let mail = h.inbox.to(&sam);
    assert!(
        mail.iter()
            .any(|m| m.subject().contains("already has a Demo account"))
    );
    assert!(!mail.iter().any(|m| m.subject().contains("email change")));

    // A wrong guess reads the same too, and nothing moved.
    for address in [&sam, &free] {
        let guess = enter_change_code(&browser, address, "123456").await;
        assert!(guess.body.contains("incorrect"), "{}", guess.body);
    }
    assert!(browser.get("/account").await.body.contains(&pat));

    // Sending another code needs a change that was started properly.
    let csrf = browser.get("/account").await.csrf();
    let other = email("other");
    let cold = browser
        .post(
            "/account/email/resend",
            &[("csrf", &csrf), ("email", &other)],
        )
        .await;
    assert!(cold.body.contains("Start the email change again"));
    assert!(h.inbox.to(&other).is_empty());
}

#[tokio::test]
async fn without_a_password_lasting_changes_need_a_recent_sign_in() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (pat, new) = (email("pat"), email("new"));
    let browser = h.browser(&app);
    browser.sign_in_with_code(&h.inbox, &pat).await;

    let db = sqlx::PgPool::connect(&std::env::var("AUTH_TEST_DATABASE_URL").unwrap())
        .await
        .unwrap();
    sqlx::query("UPDATE sessions SET created_at = now() - interval '1 hour' WHERE app_id = $1")
        .bind(&app.id)
        .execute(&db)
        .await
        .unwrap();

    let page = browser.get("/account").await;
    assert!(
        page.body
            .contains("sign in again before you change your email")
    );
    assert!(
        page.body
            .contains("sign in again before you set a password")
    );
    let refused = ask_to_change_email(&browser, &new, None).await;
    assert_eq!(refused.path(), "/sign-in");
    assert!(refused.body.contains("Sign in again to change your email."));
    let refused = browser
        .post(
            "/account/password",
            &[("csrf", &page.csrf()), ("new_password", PASSWORD)],
        )
        .await;
    assert_eq!(refused.path(), "/sign-in");
    let refused = browser
        .get("/oauth/github/start?link=1&return_to=/account")
        .await;
    assert_eq!(refused.path(), "/sign-in");
    assert!(h.inbox.to(&new).is_empty());

    // Sign-in codes have a short cooldown; move past it.
    sqlx::query(
        "UPDATE verifications SET created_at = now() - interval '1 minute' WHERE app_id = $1",
    )
    .bind(&app.id)
    .execute(&db)
    .await
    .unwrap();
    browser.sign_in_with_code(&h.inbox, &pat).await;
    let asked = ask_to_change_email(&browser, &new, None).await;
    assert_eq!(asked.path(), "/account/email", "{}", asked.body);
    let code = h.inbox.code(&new, "email change").await;
    let done = enter_change_code(&browser, &new, &code).await;
    assert!(done.body.contains("Email changed"), "{}", done.body);
}
