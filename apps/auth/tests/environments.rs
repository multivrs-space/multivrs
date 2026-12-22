//! Production and development: one app, two sets of users, keys and settings.

mod support;

use reqwest::Method;
use serde_json::{Value, json};
use support::{Harness, TestApp};

const PASSWORD: &str = "tangerine-orbit-42";

fn unique(tag: &str) -> String {
    format!("{tag}{}", &uuid::Uuid::new_v4().simple().to_string()[..10])
}

async fn both(h: &Harness) -> (TestApp, TestApp) {
    let (status, made) = h
        .call_admin(
            Method::POST,
            "/apps",
            Some(json!({ "name": "Acme", "slug": unique("e"), "owner_account": unique("acct") })),
        )
        .await;
    assert_eq!(status, 201, "{made}");
    (h.test_app(&made), h.test_app(&made["development"]))
}

async fn settings(h: &Harness, app: &TestApp) -> Value {
    let path = format!("/apps/{}", app.id);
    h.call_admin(Method::GET, &path, None).await.1["app"]["settings"].clone()
}

#[tokio::test]
async fn the_two_sides_share_nothing_but_their_name() {
    let h = Harness::start().await;
    let (live, dev) = both(&h).await;
    assert!(live.secret_key.starts_with("sk_live_") && dev.secret_key.starts_with("sk_test_"));
    assert_eq!(dev.slug, format!("{}-dev", live.slug));

    // The same address can have an account on each, and only dev pages say so.
    let email = format!("{}@example.com", unique("pat"));
    let browser = h.browser(&dev);
    browser.register(&h.inbox, &email, PASSWORD).await;
    assert!(browser.get("/sign-in").await.url.contains(&dev.slug));
    let page = h.browser(&live).sign_in(&email, PASSWORD).await;
    assert_eq!(page.path(), "/sign-in", "no such account in production");
    assert!(!page.body.contains("class=\"development\""));
    let page = h.browser(&dev).get("/sign-in").await;
    assert!(page.body.contains("class=\"development\""));

    // Localhost needs no setting up in development, and does in production.
    let ask = |app: &TestApp, to: &str| {
        format!(
            "/oauth/authorize?response_type=code&client_id={}&redirect_uri={to}&state=s\
             &code_challenge=abc&code_challenge_method=S256",
            app.id
        )
    };
    let local = "http%3A%2F%2Flocalhost%3A5173%2Fcb";
    assert_eq!(h.browser(&dev).get(&ask(&dev, local)).await.status, 200);
    assert_eq!(h.browser(&live).get(&ask(&live, local)).await.status, 400);
    let elsewhere = "https%3A%2F%2Fevil.example%2Fcb";
    assert_eq!(h.browser(&dev).get(&ask(&dev, elsewhere)).await.status, 400);
}

#[tokio::test]
async fn development_borrows_our_google_through_one_shared_address() {
    let h = Harness::start().await;
    let (live, dev) = both(&h).await;
    let email = format!("{}@example.com", unique("gee"));
    h.fake.set_next(
        "google",
        json!({ "sub": unique("g"), "email": email, "email_verified": true }),
    );
    let browser = h.browser(&dev);
    let started = browser
        .client
        .get(format!("{}/oauth/google/start", dev.origin))
        .send()
        .await
        .unwrap();
    let to = started.headers()["location"].to_str().unwrap().to_string();
    assert!(to.contains("client_id=dev-client"), "{to}");
    assert!(to.contains("auth.localhost%3A") && to.contains("%2Fshared%2Fgoogle%2Fcallback"));
    assert!(!to.contains(&dev.slug), "one address for every app");

    let page = h
        .browser(&dev)
        .get("/oauth/google/start?return_to=/account")
        .await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    assert!(page.body.contains(&email));

    // The shared address sends nobody anywhere without a sign-in under way.
    let response = browser
        .client
        .get(format!(
            "http://auth.localhost:{}/shared/google/callback?state=made-up&code=x",
            h.port
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 400);

    // Production can't borrow them.
    let (status, body) = h
        .call_admin(
            Method::PATCH,
            &format!("/apps/{}/settings", live.id),
            Some(json!({ "methods": { "google": true } })),
        )
        .await;
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (400, Some("provider_not_set_up"))
    );
}

#[tokio::test]
async fn settings_copy_across_and_deleting_follows_production() {
    let h = Harness::start().await;
    let (live, dev) = both(&h).await;
    let live_path = format!("/apps/{}", live.id);
    h.call_admin(
        Method::PATCH,
        &format!("{live_path}/settings"),
        Some(json!({ "allowed_redirect_urls": ["https://acme.test/cb"] })),
    )
    .await;
    h.call_admin(
        Method::PATCH,
        &format!("/apps/{}/settings", dev.id),
        Some(json!({ "two_factor": "required", "branding": { "primary_color": "#0f766e" } })),
    )
    .await;
    let (status, done) = h
        .call_admin(
            Method::POST,
            &format!("/apps/{}/settings/copy", dev.id),
            None,
        )
        .await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["skipped"], json!(["google", "github"]));
    let now = settings(&h, &live).await;
    assert_eq!(now["two_factor"], "required");
    assert_eq!(now["branding"]["primary_color"], "#0f766e");
    assert_eq!(now["methods"]["google"], false);
    assert_eq!(
        now["allowed_redirect_urls"],
        json!(["https://acme.test/cb"])
    );

    // Renaming either renames both.
    let dev_path = format!("/apps/{}", dev.id);
    h.call_admin(Method::PATCH, &dev_path, Some(json!({ "name": "Renamed" })))
        .await;
    let (_, got) = h.call_admin(Method::GET, &live_path, None).await;
    assert_eq!(got["app"]["name"], "Renamed");
    assert_eq!(got["sibling_id"], dev.id);

    // Development can go alone and be made again; production takes it along.
    let again = format!("{live_path}/development");
    assert_eq!(h.call_admin(Method::POST, &again, None).await.0, 400);
    assert_eq!(h.call_admin(Method::DELETE, &dev_path, None).await.0, 204);
    let (status, made) = h.call_admin(Method::POST, &again, None).await;
    assert_eq!(status, 201, "{made}");
    let new_path = format!("/apps/{}", made["client_id"].as_str().unwrap());
    assert_eq!(h.call_admin(Method::DELETE, &live_path, None).await.0, 204);
    assert_eq!(h.call_admin(Method::GET, &new_path, None).await.0, 404);
}

#[tokio::test]
async fn only_production_people_count_as_active() {
    let h = Harness::start().await;
    let (live, dev) = both(&h).await;
    for app in [&live, &dev] {
        let email = format!("{}@example.com", unique("pat"));
        h.browser(app).register(&h.inbox, &email, PASSWORD).await;
    }

    let active = async |since: &str| {
        let path = format!("/active-users?since={since}");
        let (status, found) = h.call_admin(Method::GET, &path, None).await;
        assert_eq!(status, 200, "{found}");
        let count = |app: &TestApp| {
            let apps = found["data"].as_array().unwrap();
            let row = apps.iter().find(|row| row["id"] == app.id.as_str());
            row.map_or(0, |row| row["active"].as_i64().unwrap())
        };
        (count(&live), count(&dev))
    };
    assert_eq!(active("2020-01-01T00:00:00Z").await, (1, 0));
    assert_eq!(active("2999-01-01T00:00:00Z").await, (0, 0));
}

#[tokio::test]
async fn billing_can_find_every_page_without_our_name() {
    let h = Harness::start().await;
    let (live, dev) = both(&h).await;
    let hidden = async || {
        let (status, found) = h.call_admin(Method::GET, "/hidden-badges", None).await;
        assert_eq!(status, 200, "{found}");
        let ids: Vec<String> = found["data"]
            .as_array()
            .unwrap()
            .iter()
            .map(|app| app["id"].as_str().unwrap().to_string())
            .collect();
        (ids.contains(&live.id), ids.contains(&dev.id))
    };
    assert_eq!(hidden().await, (false, false));

    let path = format!("/apps/{}/settings", live.id);
    let patch = json!({ "branding": { "hide_badge": true } });
    let (status, saved) = h.call_admin(Method::PATCH, &path, Some(patch)).await;
    assert_eq!(status, 200, "{saved}");
    assert_eq!(hidden().await, (true, false));
    let page = h.browser(&live).get("/sign-in").await;
    assert!(!page.body.contains("Secured by"));
}

#[tokio::test]
async fn sign_in_pages_take_the_layout_the_app_chose() {
    let h = Harness::start().await;
    let (live, _) = both(&h).await;
    let path = format!("/apps/{}/settings", live.id);
    let page = h.browser(&live).get("/sign-in").await;
    assert!(!page.body.contains("class=\"split\""));
    assert!(!page.body.contains("Back to website"));

    let patch = json!({ "branding": {
        "layout": "split",
        "headline": "Ship <b>today</b>",
        "home_url": "https://example.com/?a=\"1",
    } });
    let (status, saved) = h.call_admin(Method::PATCH, &path, Some(patch)).await;
    assert_eq!(status, 200, "{saved}");
    // Every sign-in page follows, and nothing typed becomes markup.
    for address in ["/sign-in", "/sign-up"] {
        let page = h.browser(&live).get(address).await;
        assert!(page.body.contains("class=\"split\""), "{address}");
        assert!(page.body.contains("Ship &lt;b&gt;today"), "{address}");
        assert!(page.body.contains("Back to website"), "{address}");
        assert!(!page.body.contains("a=\"1"), "{address}");
    }

    let patch = json!({ "branding": { "layout": "sideways" } });
    let (status, _) = h.call_admin(Method::PATCH, &path, Some(patch)).await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn old_activity_is_deleted_but_sign_ups_are_kept() {
    let h = Harness::start().await;
    let (live, _) = both(&h).await;
    let email = format!("{}@example.com", unique("pat"));
    h.browser(&live).register(&h.inbox, &email, PASSWORD).await;
    let db = &h.db;
    let age = format!("{} days", multivrs_auth::KEEP_ACTIVITY_DAYS + 1);
    sqlx::query("UPDATE audit_log SET at = now() - $2::interval WHERE app_id = $1")
        .bind(&live.id)
        .bind(&age)
        .execute(db)
        .await
        .unwrap();
    sqlx::query("UPDATE user_days SET day = day - $2::interval WHERE app_id = $1")
        .bind(&live.id)
        .bind(&age)
        .execute(db)
        .await
        .unwrap();
    multivrs_auth::sweep(db).await.unwrap();
    let left: Vec<(String,)> = sqlx::query_as("SELECT action FROM audit_log WHERE app_id = $1")
        .bind(&live.id)
        .fetch_all(db)
        .await
        .unwrap();
    assert_eq!(left, vec![("user.created".to_string(),)]);
    let days: (i64,) = sqlx::query_as("SELECT count(*) FROM user_days WHERE app_id = $1")
        .bind(&live.id)
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(days.0, 0);
}

#[tokio::test]
async fn emails_are_counted_and_billing_can_pause_sign_in_ones() {
    let h = Harness::start().await;
    let (live, _) = both(&h).await;
    let email = format!("{}@example.com", unique("pat"));
    h.browser(&live).register(&h.inbox, &email, PASSWORD).await;

    let usage = async || {
        let (status, found) = h
            .call_admin(Method::GET, "/emails-sent?since=2020-01-01T00:00:00Z", None)
            .await;
        assert_eq!(status, 200, "{found}");
        let row = found["data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == live.id.as_str())
            .cloned()
            .unwrap();
        (
            row["sent"].as_i64().unwrap(),
            row["paused"].as_bool().unwrap(),
        )
    };
    let (sent, paused) = usage().await;
    assert!(sent >= 1, "the verification code counts");
    assert!(!paused);
    let page = h.browser(&live).get("/sign-in?fresh=1").await;
    assert!(page.body.contains("Email me a"), "email sign-in is on");

    let path = format!("/apps/{}/settings", live.id);
    let pause = json!({ "limits": { "sign_in_emails_paused": true } });
    let (status, saved) = h.call_admin(Method::PATCH, &path, Some(pause)).await;
    assert_eq!(status, 200, "{saved}");
    assert!(usage().await.1);
    let page = h.browser(&live).get("/sign-in?fresh=1").await;
    assert!(
        !page.body.contains("Email me a"),
        "paused, so only the password"
    );
    // The owner's own settings are untouched.
    assert_eq!(settings(&h, &live).await["methods"]["email_code"], true);
    // A password still gets them in.
    let page = h.browser(&live).sign_in(&email, PASSWORD).await;
    assert_ne!(page.path(), "/sign-in");
}

#[tokio::test]
async fn an_app_that_only_emails_codes_pauses_too_and_says_so() {
    let h = Harness::start().await;
    let (live, _) = both(&h).await;
    let path = format!("/apps/{}/settings", live.id);
    let only_codes = json!({ "methods": { "password": false, "email_code": true } });
    let (status, saved) = h.call_admin(Method::PATCH, &path, Some(only_codes)).await;
    assert_eq!(status, 200, "{saved}");
    let browser = h.browser(&live);
    let form = browser.get("/sign-in?fresh=1").await;
    assert!(form.body.contains("Email me a"));

    let pause = json!({ "limits": { "sign_in_emails_paused": true } });
    let (status, saved) = h.call_admin(Method::PATCH, &path, Some(pause)).await;
    assert_eq!(status, 200, "{saved}");
    let page = h.browser(&live).get("/sign-in?fresh=1").await;
    assert!(!page.body.contains("Email me a"));
    assert!(page.body.contains("Signing in by email is paused"));
    // A form opened before the pause sends nothing either.
    let address = format!("{}@example.com", unique("pat"));
    browser
        .post(
            "/sign-in/code",
            &[("csrf", &form.csrf()), ("email", &address)],
        )
        .await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(h.inbox.to(&address).is_empty());
}
