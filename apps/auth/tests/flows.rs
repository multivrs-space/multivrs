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

    // An unverified provider email is not enough to sign in.
    h.fake.set_next(
        "google",
        json!({ "sub": "g-2", "email": email("x"), "email_verified": false }),
    );
    let page = h
        .browser(&app)
        .get("/oauth/google/start?return_to=/account")
        .await;
    assert_eq!(page.path(), "/sign-in");
    assert!(page.body.contains("no verified email"));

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
