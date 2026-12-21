//! Usernames, email links, two-factor and passkeys, end to end against real
//! Postgres. Run with scripts/test-auth.sh.

mod support;

use multivrs_auth::second_factor::{STEP_SECONDS, code_at};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::passkey::Authenticator;
use support::{Browser, Harness, Page, REDIRECT, TestApp};

const PASSWORD: &str = "tangerine-orbit-42";

fn email(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..8];
    format!("{tag}-{unique}@example.com")
}

/// Password and codes, plus the methods and settings given.
fn settings(methods: Value, more: Value) -> Value {
    let mut all = json!({
        "methods": { "password": true, "email_code": true, "google": true },
        "allowed_redirect_urls": [REDIRECT],
    });
    for (key, value) in methods.as_object().unwrap() {
        all["methods"][key] = value.clone();
    }
    for (key, value) in more.as_object().unwrap() {
        all[key] = value.clone();
    }
    all
}

async fn database() -> PgPool {
    PgPool::connect(&std::env::var("AUTH_TEST_DATABASE_URL").unwrap())
        .await
        .unwrap()
}

/// Make every session in an app look an hour old.
async fn age_sessions(db: &PgPool, app: &TestApp) {
    sqlx::query("UPDATE sessions SET created_at = now() - interval '1 hour' WHERE app_id = $1")
        .bind(&app.id)
        .execute(db)
        .await
        .unwrap();
}

async fn skip_cooldown(db: &PgPool, app: &TestApp) {
    sqlx::query(
        "UPDATE verifications SET created_at = now() - interval '1 minute' WHERE app_id = $1",
    )
    .bind(&app.id)
    .execute(db)
    .await
    .unwrap();
}

fn authorize_path(app: &TestApp) -> String {
    format!(
        "/oauth/authorize?response_type=code&client_id={}&redirect_uri={}&state=st-1",
        app.id,
        encode(REDIRECT)
    )
}

fn encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

/// The text between two markers on a page.
fn between<'a>(page: &'a Page, before: &str, after: &str) -> &'a str {
    let start = page
        .body
        .find(before)
        .unwrap_or_else(|| panic!("no {before} on {}: {}", page.url, page.body))
        + before.len();
    let end = page.body[start..].find(after).unwrap();
    &page.body[start..start + end]
}

// ---------------------------------------------------------------- usernames

#[tokio::test]
async fn usernames_are_chosen_at_sign_up_and_sign_people_in() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(json!({ "username": true }), json!({})))
        .await;
    let (ada, eve) = (email("ada"), email("eve"));
    let sign_up = async |browser: &Browser, address: &str, username: &str| {
        let csrf = browser.get("/sign-up").await.csrf();
        browser
            .post(
                "/sign-up",
                &[
                    ("csrf", &csrf),
                    ("return_to", "/account"),
                    ("email", address),
                    ("password", PASSWORD),
                    ("username", username),
                ],
            )
            .await
    };

    let browser = h.browser(&app);
    let short = sign_up(&browser, &ada, "ad").await;
    assert!(short.body.contains("from 3 to 30"), "{}", short.body);
    let page = sign_up(&browser, &ada, "Ada.L").await;
    assert_eq!(page.path(), "/verify-email", "{}", page.body);
    let code = h.inbox.code(&ada, "verification").await;
    let page = browser
        .post(
            "/verify-email",
            &[("csrf", &page.csrf()), ("email", &ada), ("code", &code)],
        )
        .await;
    assert!(page.body.contains("ada.l"), "{}", page.body);

    // Taken whatever the capitals, and by nobody else's password.
    let other = h.browser(&app);
    let taken = sign_up(&other, &eve, "ADA.L").await;
    assert!(taken.body.contains("That username is taken"));
    let wrong = other.sign_in("ada.l", "not-the-password").await;
    assert!(
        wrong
            .body
            .contains("Email, username or password is incorrect.")
    );
    let signed_in = other.sign_in("Ada.L", PASSWORD).await;
    assert_eq!(signed_in.path(), "/account", "{}", signed_in.body);

    let changed = other
        .post(
            "/account/username",
            &[("csrf", &signed_in.csrf()), ("username", "countess")],
        )
        .await;
    assert!(changed.body.contains("Username saved."));
    let reserved = other
        .post(
            "/account/username",
            &[("csrf", &changed.csrf()), ("username", "admin")],
        )
        .await;
    assert!(reserved.body.contains("available"), "{}", reserved.body);
    assert_eq!(
        h.browser(&app).sign_in("countess", PASSWORD).await.path(),
        "/account"
    );
    assert_eq!(
        h.browser(&app).sign_in("ada.l", PASSWORD).await.path(),
        "/sign-in"
    );
}

#[tokio::test]
async fn a_username_means_nothing_when_the_app_has_them_off() {
    let h = Harness::start().await;
    let app = h.create_app(settings(json!({}), json!({}))).await;
    let page = h.browser(&app).sign_in("ada", PASSWORD).await;
    assert!(page.body.contains("Enter a valid email address."));
}

// ---------------------------------------------------------------- email links

async fn ask_by_email(browser: &Browser, address: &str, return_to: &str) -> Page {
    let csrf = browser.get("/sign-in?fresh=1").await.csrf();
    browser
        .post(
            "/sign-in/code",
            &[
                ("csrf", &csrf),
                ("return_to", return_to),
                ("email", address),
            ],
        )
        .await
}

async fn press(browser: &Browser, page: &Page, link: &str) -> Page {
    let token = link.split_once("token=").unwrap().1;
    browser
        .post("/sign-in/link", &[("csrf", &page.csrf()), ("token", token)])
        .await
}

#[tokio::test]
async fn an_emailed_link_signs_in_once_and_takes_its_code_with_it() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(json!({ "email_link": true }), json!({})))
        .await;
    let pat = email("pat");
    let browser = h.browser(&app);
    let asked = ask_by_email(&browser, &pat, &authorize_path(&app)).await;
    assert!(asked.body.contains("Open the link"), "{}", asked.body);
    let code = h.inbox.code(&pat, "sign-in").await;
    let link = h.inbox.link(&pat).await;

    // Looking doesn't use it up, so a mail scanner can't spend it.
    h.browser(&app).get(&link).await;
    let page = browser.get(&link).await;
    assert!(page.body.contains("data-at-once"), "{}", page.body);
    // Back to where this browser was going.
    let done = press(&browser, &page, &link).await;
    assert!(done.url.starts_with(REDIRECT), "{done:?}");

    let other = h.browser(&app);
    let csrf = other.get("/sign-in").await;
    let again = press(&other, &csrf, &link).await;
    assert!(again.body.contains("already used"), "{}", again.body);
    assert!(
        browser
            .get(&link)
            .await
            .body
            .contains("This link has expired")
    );
    let spent = browser
        .post(
            "/sign-in/code/verify",
            &[("csrf", &page.csrf()), ("email", &pat), ("code", &code)],
        )
        .await;
    assert_eq!(spent.path(), "/sign-in/code");
}

#[tokio::test]
async fn links_opened_elsewhere_need_a_press_or_are_refused_by_choice() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(
            json!({ "email_link": true, "email_code": false }),
            json!({}),
        ))
        .await;
    let db = database().await;
    let pat = email("pat");
    let (laptop, phone) = (h.browser(&app), h.browser(&app));
    let asked = ask_by_email(&laptop, &pat, "/account").await;
    // Codes are off, so there's no code to type or to send.
    assert!(!asked.body.contains("data-otp"), "{}", asked.body);
    let link = h.inbox.link(&pat).await;
    assert_eq!(
        h.inbox.to(&pat)[0].subject(),
        "Your Demo sign-in link".to_string()
    );
    let page = phone.get(&link).await;
    assert!(!page.body.contains("data-at-once") && page.body.contains(&pat));
    assert_eq!(press(&phone, &page, &link).await.path(), "/account");

    h.put_settings(
        &app,
        settings(
            json!({ "email_link": true, "email_code": false }),
            json!({ "email_link_same_browser": true }),
        ),
    )
    .await;
    skip_cooldown(&db, &app).await;
    ask_by_email(&laptop, &pat, "/account").await;
    let link = h.inbox.link(&pat).await;
    let stranger = h.browser(&app);
    let page = stranger.get(&link).await;
    assert!(page.body.contains("Open this where you started"));
    let csrf = stranger.get("/sign-in").await;
    assert_eq!(press(&stranger, &csrf, &link).await.path(), "/sign-in");
    let page = laptop.get(&link).await;
    assert_eq!(press(&laptop, &page, &link).await.path(), "/account");
}

#[tokio::test]
async fn a_verification_link_never_confirms_a_strangers_sign_up() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(json!({ "email_link": true }), json!({})))
        .await;
    let victim = email("victim");
    // A stranger signs up with someone else's address and their own password.
    let stranger = h.browser(&app);
    stranger.sign_up(&victim, PASSWORD).await;
    let link = h.inbox.link(&victim).await;
    let owner = h.browser(&app);
    let page = owner.get(&link).await;
    assert!(page.body.contains("Open this where you started"));
    let csrf = owner.get("/sign-in").await;
    assert_eq!(press(&owner, &csrf, &link).await.path(), "/sign-in");
    let still_out = h.browser(&app).sign_in(&victim, PASSWORD).await;
    assert_eq!(still_out.path(), "/verify-email");

    // In the browser that signed up, it works.
    let page = stranger.get(&link).await;
    assert_eq!(press(&stranger, &page, &link).await.path(), "/account");
}

// ---------------------------------------------------------------- two-factor

fn unbase32(text: &str) -> Vec<u8> {
    let (mut out, mut buffer, mut bits) = (Vec::new(), 0u32, 0u32);
    for c in text.bytes() {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            _ => c - b'2' + 26,
        };
        buffer = (buffer << 5) | u32::from(value);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    out
}

/// Someone's authenticator app.
struct Phone {
    secret: Vec<u8>,
    db: PgPool,
}

impl Phone {
    fn now(&self) -> String {
        let seconds = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        code_at(&self.secret, seconds / STEP_SECONDS)
    }

    /// The code after the last one used, without waiting 30 seconds for it.
    async fn next(&self, app: &TestApp) -> String {
        sqlx::query("UPDATE totp_factors SET last_step = 0 WHERE app_id = $1")
            .bind(&app.id)
            .execute(&self.db)
            .await
            .unwrap();
        self.now()
    }
}

/// Turn two-factor on from the set-up page; returns the app and backup codes.
async fn turn_on(browser: &Browser, db: &PgPool) -> (Phone, Vec<String>) {
    let csrf = browser.get("/account").await.csrf();
    let page = browser
        .post("/account/two-factor", &[("csrf", &csrf)])
        .await;
    let secret = between(&page, "data-copy=\"", "\"");
    let phone = Phone {
        secret: unbase32(secret),
        db: db.clone(),
    };
    let done = confirm(browser, &page, &phone.now()).await;
    let codes = between(&done, "<ul class=\"codes\">", "</ul>")
        .replace("<li>", "")
        .split("</li>")
        .filter(|code| !code.is_empty())
        .map(str::to_string)
        .collect();
    (phone, codes)
}

async fn confirm(browser: &Browser, page: &Page, code: &str) -> Page {
    let return_to = between(page, "name=\"return_to\" value=\"", "\"").replace("&amp;", "&");
    browser
        .post(
            "/account/two-factor/confirm",
            &[
                ("csrf", &page.csrf()),
                ("return_to", &return_to),
                ("code", code),
            ],
        )
        .await
}

async fn second(browser: &Browser, page: &Page, code: &str, backup: bool) -> Page {
    let csrf = page.csrf();
    let mut form = vec![("csrf", csrf.as_str()), ("code", code)];
    if backup {
        form.push(("backup", "1"));
    }
    browser.post("/sign-in/two-factor", &form).await
}

#[tokio::test]
async fn two_factor_asks_at_every_sign_in_and_codes_work_once() {
    let h = Harness::start().await;
    let app = h.create_app(settings(json!({}), json!({}))).await;
    let db = database().await;
    let pat = email("pat");
    let (laptop, old) = (h.browser(&app), h.browser(&app));
    laptop.register(&h.inbox, &pat, PASSWORD).await;
    old.sign_in(&pat, PASSWORD).await;

    // A wrong first code turns nothing on.
    let csrf = laptop.get("/account").await.csrf();
    let page = laptop.post("/account/two-factor", &[("csrf", &csrf)]).await;
    assert!(page.body.contains("<svg") && !page.body.contains("<?xml"));
    let wrong = confirm(&laptop, &page, "000000").await;
    assert!(
        wrong.body.contains("That code is incorrect"),
        "{}",
        wrong.body
    );
    assert_eq!(
        h.browser(&app).sign_in(&pat, PASSWORD).await.path(),
        "/account"
    );

    let (phone, backup) = turn_on(&laptop, &db).await;
    assert_eq!(backup.len(), 10);
    let account = laptop.get("/account").await;
    assert!(account.body.contains("10 of 10 left"), "{}", account.body);
    assert_eq!(
        old.get("/account").await.path(),
        "/sign-in",
        "other devices are signed out"
    );
    assert!(
        h.inbox
            .to(&pat)
            .iter()
            .any(|m| m.subject().contains("Two-factor is on"))
    );

    // The password alone gets no session.
    let browser = h.browser(&app);
    let step = browser.sign_in(&pat, PASSWORD).await;
    assert_eq!(step.path(), "/sign-in/two-factor", "{}", step.body);
    assert_eq!(browser.get("/account").await.path(), "/sign-in");
    let code = phone.next(&app).await;
    let done = second(&browser, &step, &code, false).await;
    assert_eq!(done.path(), "/account", "{}", done.body);

    // The same code again, seconds later, is refused.
    let thief = h.browser(&app);
    let step = thief.sign_in(&pat, PASSWORD).await;
    let replayed = second(&thief, &step, &code, false).await;
    assert!(replayed.body.contains("That code is incorrect"));
    // A backup code works once, however it's typed.
    let typed = backup[0].to_uppercase().replace('-', " ");
    assert_eq!(second(&thief, &step, &typed, true).await.path(), "/account");
    let again = h.browser(&app);
    let step = again.sign_in(&pat, PASSWORD).await;
    let used = second(&again, &step, &backup[0], true).await;
    assert!(used.body.contains("already used"), "{}", used.body);

    // Every other first factor asks too: an email code, Google, a reset.
    let browser = h.browser(&app);
    let by_code = browser.sign_in_with_code(&h.inbox, &pat).await;
    assert_eq!(by_code.path(), "/sign-in/two-factor");
    h.fake.set_next(
        "google",
        json!({ "sub": format!("g-{pat}"), "email": pat, "email_verified": true }),
    );
    let by_google = h.browser(&app).get("/oauth/google/start").await;
    assert_eq!(by_google.path(), "/sign-in/two-factor");
    let browser = h.browser(&app);
    let csrf = browser.get("/forgot-password").await.csrf();
    browser
        .post("/forgot-password", &[("csrf", &csrf), ("email", &pat)])
        .await;
    let code = h.inbox.code(&pat, "password reset").await;
    let by_reset = browser
        .post(
            "/reset-password",
            &[
                ("csrf", &csrf),
                ("email", &pat),
                ("code", &code),
                ("password", "another-strong-pass-9"),
            ],
        )
        .await;
    assert_eq!(by_reset.path(), "/sign-in/two-factor", "{}", by_reset.body);
}

#[tokio::test]
async fn guessing_the_second_step_is_stopped_for_the_account() {
    let h = Harness::start().await;
    let app = h.create_app(settings(json!({}), json!({}))).await;
    let db = database().await;
    let pat = email("pat");
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;
    let (phone, _) = turn_on(&browser, &db).await;

    // Starting the sign-in again doesn't reset the count.
    for _ in 0..2 {
        let thief = h.browser(&app);
        let step = thief.sign_in(&pat, PASSWORD).await;
        for _ in 0..5 {
            let wrong = second(&thief, &step, "000000", false).await;
            assert!(
                wrong.body.contains("That code is incorrect"),
                "{}",
                wrong.body
            );
        }
    }
    let browser = h.browser(&app);
    let step = browser.sign_in(&pat, PASSWORD).await;
    let code = phone.next(&app).await;
    let locked = second(&browser, &step, &code, false).await;
    assert!(
        locked.body.contains("Too many wrong codes"),
        "{}",
        locked.body
    );
    sqlx::query(
        "UPDATE totp_factors SET failures_since = now() - interval '16 minutes' WHERE app_id = $1",
    )
    .bind(&app.id)
    .execute(&db)
    .await
    .unwrap();
    assert_eq!(
        second(&browser, &step, &code, false).await.path(),
        "/account"
    );
}

#[tokio::test]
async fn turning_two_factor_on_or_off_needs_the_password_again() {
    let h = Harness::start().await;
    let app = h.create_app(settings(json!({}), json!({}))).await;
    let db = database().await;
    let pat = email("pat");
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;
    age_sessions(&db, &app).await;

    // An old session can't see a secret by going straight to the page, or by
    // making up the cookie that says a password was given.
    let page = browser.get("/account/two-factor").await;
    assert_eq!(page.path(), "/sign-in");
    let (id,): (String,) =
        sqlx::query_as("UPDATE sessions SET token_hash = $2 WHERE app_id = $1 RETURNING id")
            .bind(&app.id)
            .bind(multivrs_auth::crypto::sha256(b"stolen"))
            .fetch_one(&db)
            .await
            .unwrap();
    let thief = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .resolve(&format!("{}.auth.localhost", app.slug), h.addr)
        .build()
        .unwrap();
    for (made_up, path, status) in [
        (String::new(), "/account", 200),
        (id.clone(), "/account/two-factor", 303),
        (format!("9999999999.{id}"), "/account/two-factor", 303),
    ] {
        let answer = thief
            .get(format!("{}{path}", app.origin))
            .header("cookie", format!("__mv_session=stolen; __mv_2fa={made_up}"))
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), status, "{made_up}");
    }
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE app_id = $1")
        .bind(&app.id)
        .execute(&db)
        .await
        .unwrap();
    browser.sign_in(&pat, PASSWORD).await;
    age_sessions(&db, &app).await;

    let csrf = browser.get("/account").await.csrf();
    let refused = browser
        .post(
            "/account/two-factor",
            &[("csrf", &csrf), ("current_password", "nope")],
        )
        .await;
    assert!(refused.body.contains("Your current password is incorrect."));
    let allowed = browser
        .post(
            "/account/two-factor",
            &[("csrf", &csrf), ("current_password", PASSWORD)],
        )
        .await;
    assert_eq!(allowed.path(), "/account/two-factor");
    let secret = between(&allowed, "data-copy=\"", "\"");
    let phone = Phone {
        secret: unbase32(secret),
        db: db.clone(),
    };
    confirm(&browser, &allowed, &phone.now()).await;

    let off = browser
        .post("/account/two-factor/off", &[("csrf", &csrf)])
        .await;
    assert!(off.body.contains("Your current password is incorrect."));
    let codes = browser
        .post(
            "/account/two-factor/codes",
            &[("csrf", &csrf), ("current_password", PASSWORD)],
        )
        .await;
    assert!(codes.body.contains("Your new backup codes"));
    let off = browser
        .post(
            "/account/two-factor/off",
            &[("csrf", &csrf), ("current_password", PASSWORD)],
        )
        .await;
    assert!(off.body.contains("Two-factor is off."), "{}", off.body);
    assert_eq!(
        h.browser(&app).sign_in(&pat, PASSWORD).await.path(),
        "/account"
    );
}

#[tokio::test]
async fn an_app_can_require_two_factor_and_reset_it_for_someone_locked_out() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(json!({}), json!({ "two_factor": "required" })))
        .await;
    let db = database().await;
    let pat = email("pat");
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;

    // Signed in, but sent to set it up before reaching the app.
    let page = browser.get(&authorize_path(&app)).await;
    assert_eq!(page.path(), "/account/two-factor", "{}", page.body);
    let phone = Phone {
        secret: unbase32(between(&page, "data-copy=\"", "\"")),
        db: db.clone(),
    };
    let done = confirm(&browser, &page, &phone.now()).await;
    let onward = between(&done, "<a class=\"button primary\" href=\"", "\"").replace("&amp;", "&");
    let back = browser.get(&onward).await;
    assert!(back.url.starts_with(REDIRECT), "{back:?}");
    let csrf = browser.get("/account").await.csrf();
    let off = browser
        .post("/account/two-factor/off", &[("csrf", &csrf)])
        .await;
    assert!(off.body.contains("This app requires two-factor."));

    // Lost the phone and the codes: the dashboard resets it.
    let (_, found) = h
        .call_admin(
            reqwest::Method::GET,
            &format!("/apps/{}/users?query={}", app.id, encode(&pat)),
            None,
        )
        .await;
    let id = found["data"][0]["id"].as_str().unwrap();
    let path = format!("/apps/{}/users/{id}", app.id);
    let (_, detail) = h.call_admin(reqwest::Method::GET, &path, None).await;
    assert_eq!(detail["two_factor"]["codes_left"], 10, "{detail}");
    let other = h.create_app(settings(json!({}), json!({}))).await;
    let foreign = format!("/apps/{}/users/{id}/two-factor", other.id);
    let delete = reqwest::Method::DELETE;
    assert_eq!(h.call_admin(delete.clone(), &foreign, None).await.0, 404);
    let reset = format!("{path}/two-factor");
    assert_eq!(h.call_admin(delete, &reset, None).await.0, 204);
    let browser = h.browser(&app);
    assert_eq!(browser.sign_in(&pat, PASSWORD).await.path(), "/account");
    let page = browser.get(&authorize_path(&app)).await;
    assert_eq!(page.path(), "/account/two-factor");
}

// ---------------------------------------------------------------- passkeys

async fn add_passkey(app: &TestApp, browser: &Browser) -> Authenticator {
    let csrf = browser.get("/account").await.csrf();
    let (status, started) = browser
        .post_json("/account/passkeys/start", &json!({ "csrf": csrf }))
        .await;
    assert_eq!(status, 200, "{started}");
    let selection = &started["options"]["publicKey"]["authenticatorSelection"];
    assert_eq!(selection["residentKey"], "required");
    assert_eq!(selection["userVerification"], "required");
    let (device, credential) = Authenticator::create(&app.origin, &started["options"]);
    let (status, done) = browser
        .post_json(
            "/account/passkeys/finish",
            &json!({ "csrf": csrf, "token": started["token"], "credential": credential }),
        )
        .await;
    assert_eq!(status, 200, "{done}");
    assert!(
        done["redirect"].as_str().unwrap().contains("Passkey+added"),
        "{done}"
    );
    device
}

async fn use_passkey(browser: &Browser, device: &Authenticator) -> (u16, Value, Value) {
    let csrf = browser.get("/sign-in?fresh=1").await.csrf();
    let (_, started) = browser
        .post_json("/passkeys/sign-in/start", &json!({ "csrf": csrf }))
        .await;
    let body = json!({
        "csrf": csrf,
        "token": started["token"],
        "return_to": "/account",
        "credential": device.sign_in(&started["options"]),
    });
    let (status, answer) = browser.post_json("/passkeys/sign-in/finish", &body).await;
    (status, answer, body)
}

#[tokio::test]
async fn a_passkey_signs_in_by_itself_and_counts_as_two_factors() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(
            json!({ "passkey": true }),
            json!({ "two_factor": "required" }),
        ))
        .await;
    let pat = email("pat");
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;
    let mut device = add_passkey(&app, &browser).await;

    let fresh = h.browser(&app);
    let (status, answer, body) = use_passkey(&fresh, &device).await;
    assert_eq!((status, &answer["redirect"]), (200, &json!("/account")));
    let account = fresh.get("/account").await;
    assert!(account.body.contains(&pat) && account.body.contains("1 passkey"));
    let back = fresh.get(&authorize_path(&app)).await;
    assert!(back.url.starts_with(REDIRECT), "{back:?}");

    // The same answer can't be sent twice.
    let (status, _) = fresh.post_json("/passkeys/sign-in/finish", &body).await;
    assert_eq!(status, 400);
    // A touch without a fingerprint, face or PIN isn't enough.
    device.verifies_user = false;
    let stranger = h.browser(&app);
    assert_eq!(use_passkey(&stranger, &device).await.0, 400);
    assert_eq!(stranger.get("/account").await.path(), "/sign-in");
    device.verifies_user = true;

    // Signed for another site, or with another key, it's refused.
    let other = h
        .create_app(settings(json!({ "passkey": true }), json!({})))
        .await;
    assert_eq!(use_passkey(&h.browser(&other), &device).await.0, 400);
    let options = json!({ "publicKey": {
        "rp": { "id": format!("{}.auth.localhost", app.slug) },
        "user": { "id": "AAAAAAAAAAAAAAAAAAAAAA" },
        "challenge": "AAAA",
    } });
    let (mut forged, _) = Authenticator::create(&app.origin, &options);
    forged.credential_id = device.credential_id.clone();
    assert_eq!(use_passkey(&stranger, &forged).await.0, 400);
}

#[tokio::test]
async fn adding_a_passkey_needs_proof_and_the_last_way_in_stays() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(json!({ "passkey": true }), json!({})))
        .await;
    let db = database().await;
    let pat = email("pat");
    let browser = h.browser(&app);
    browser.register(&h.inbox, &pat, PASSWORD).await;
    add_passkey(&app, &browser).await;
    age_sessions(&db, &app).await;

    let page = browser.get("/account").await;
    let csrf = page.csrf();
    let (_, refused) = browser
        .post_json("/account/passkeys/start", &json!({ "csrf": csrf }))
        .await;
    assert!(
        refused["redirect"]
            .as_str()
            .unwrap()
            .contains("password+is+incorrect"),
        "{refused}"
    );
    let (status, _) = browser
        .post_json("/account/passkeys/start", &json!({ "csrf": "nope" }))
        .await;
    assert_eq!(status, 400);

    // Only the passkey is left as a way in, so it can't be removed.
    sqlx::query("DELETE FROM identities WHERE app_id = $1")
        .bind(&app.id)
        .execute(&db)
        .await
        .unwrap();
    let only = settings(json!({ "passkey": true, "email_code": false }), json!({}));
    h.put_settings(&app, only).await;
    let id = between(&page, "/account/passkeys/", "/remove");
    let remove = format!("/account/passkeys/{id}/remove");
    let kept = browser.post(&remove, &[("csrf", &csrf)]).await;
    assert!(
        kept.body.contains("at least one other way"),
        "{}",
        kept.body
    );
    h.put_settings(&app, settings(json!({ "passkey": true }), json!({})))
        .await;
    let gone = browser.post(&remove, &[("csrf", &csrf)]).await;
    assert!(gone.body.contains("Passkey removed."), "{}", gone.body);
}

#[tokio::test]
async fn proving_an_address_clears_what_a_stranger_set_up() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings(
            json!({ "passkey": true }),
            json!({ "require_email_verification": false }),
        ))
        .await;
    let db = database().await;
    let victim = email("victim");
    let stranger = h.browser(&app);
    stranger.sign_up(&victim, PASSWORD).await;
    let device = add_passkey(&app, &stranger).await;
    turn_on(&stranger, &db).await;

    // The owner isn't asked for the stranger's second step, and the
    // stranger's passkey no longer opens the account.
    let owner = h.browser(&app);
    let page = owner.sign_in_with_code(&h.inbox, &victim).await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    assert_eq!(use_passkey(&h.browser(&app), &device).await.0, 400);
    assert_eq!(stranger.get("/account").await.path(), "/sign-in");
}
