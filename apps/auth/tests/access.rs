//! Invitations, the waitlist and an app's numbers over time, against real
//! Postgres. Run with scripts/test-auth.sh.

mod support;

use chrono::{Datelike, Days, Months, NaiveDate, Utc};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{ADMIN_TOKEN, Browser, Harness, Inbox, Page, TestApp};

const PASSWORD: &str = "tangerine-orbit-42";

fn email(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..8];
    format!("{tag}-{unique}@example.com")
}

fn settings(mode: &str, allowlist: &[&str], blocklist: &[&str]) -> Value {
    json!({
        "methods": { "password": true, "email_code": true, "google": true },
        "restrictions": { "mode": mode, "allowlist": allowlist, "blocklist": blocklist },
    })
}

async fn admin(h: &Harness, method: reqwest::Method, path: &str, body: Option<Value>) -> Value {
    let mut request = h
        .admin
        .request(method, format!("http://{}/admin/apps/{path}", h.addr))
        .bearer_auth(ADMIN_TOKEN);
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.unwrap();
    let text = response.text().await.unwrap();
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

async fn invite(h: &Harness, app: &TestApp, emails: &[&str]) -> Value {
    let path = format!("{}/invitations", app.id);
    admin(
        h,
        reqwest::Method::POST,
        &path,
        Some(json!({ "emails": emails })),
    )
    .await
}

async fn list(h: &Harness, app: &TestApp, status: &str) -> Value {
    let path = format!("{}/invitations?status={status}", app.id);
    admin(h, reqwest::Method::GET, &path, None).await
}

/// The newest invitation link sent to an address.
async fn invitation(inbox: &Inbox, address: &str) -> String {
    let mail = inbox.to(address).pop().expect("an invitation");
    let text = mail.data.replace("=\r\n", "").replace("=3D", "=");
    let at = text.find("/sign-up?invite=").expect("a link");
    text[at..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || "/-_?=".contains(*c))
        .collect()
}

async fn join(browser: &Browser, address: &str) -> Page {
    let csrf = browser.get("/waitlist").await.csrf();
    browser
        .post("/waitlist", &[("csrf", &csrf), ("email", address)])
        .await
}

#[tokio::test]
async fn invite_only_apps_let_in_people_who_are_invited_or_listed() {
    let h = Harness::start().await;
    let app = h
        .create_app(settings("restricted", &["@team.dev"], &[]))
        .await;
    let (ada, eve) = (email("ada"), email("eve"));
    let browser = h.browser(&app);
    assert!(browser.get("/sign-in").await.body.contains("by invitation"));
    let page = browser.sign_up(&ada, PASSWORD).await;
    assert!(page.body.contains("invitation-only"), "{}", page.body);

    let sent = invite(&h, &app, &[&ada, "nonsense", "x@mailinator.com"]).await;
    assert_eq!(sent["invited"], json!([ada]));
    assert_eq!(sent["skipped"].as_array().unwrap().len(), 2);
    let again = invite(&h, &app, &[&ada]).await;
    assert_eq!(again["skipped"][0]["reason"], "Invited a moment ago");
    assert_eq!(h.inbox.to(&ada).len(), 1);

    let page = browser.get(&invitation(&h.inbox, &ada).await).await;
    assert!(page.body.contains(&ada), "the address is filled in");
    assert!(page.body.contains("You&#39;re invited") || page.body.contains("You're invited"));
    browser.register(&h.inbox, &ada, PASSWORD).await;
    let joined = list(&h, &app, "joined").await;
    assert_eq!(joined["data"][0]["email"], json!(ada));
    assert_eq!(
        joined["counts"],
        json!({ "waiting": 0, "invited": 0, "joined": 1 })
    );
    let known = invite(&h, &app, &[&ada]).await;
    assert_eq!(known["skipped"][0]["reason"], "Already has an account");

    // The invitation was for one address, and the list still works.
    let page = h.browser(&app).sign_up(&eve, PASSWORD).await;
    assert!(page.body.contains("invitation-only"));
    let teammate = format!("{}@team.dev", &eve[..12]);
    h.browser(&app)
        .register(&h.inbox, &teammate, PASSWORD)
        .await;
}

#[tokio::test]
async fn a_withdrawn_invitation_stops_working() {
    let h = Harness::start().await;
    let app = h.create_app(settings("restricted", &[], &[])).await;
    let ada = email("ada");
    invite(&h, &app, &[&ada]).await;
    let id = list(&h, &app, "invited").await["data"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Another app can't touch it.
    let other = h.create_app(settings("restricted", &[], &[])).await;
    let path = format!("{}/invitations/{id}", other.id);
    admin(&h, reqwest::Method::DELETE, &path, None).await;
    assert_eq!(list(&h, &app, "invited").await["total"], 1);
    let elsewhere = h.browser(&other);
    let link = invitation(&h.inbox, &ada).await;
    assert!(!elsewhere.get(&link).await.body.contains(&ada));

    let path = format!("{}/invitations/{id}", app.id);
    admin(&h, reqwest::Method::DELETE, &path, None).await;
    let browser = h.browser(&app);
    assert!(!browser.get(&link).await.body.contains(&ada));
    let page = browser.sign_up(&ada, PASSWORD).await;
    assert!(page.body.contains("invitation-only"));
}

#[tokio::test]
async fn the_waitlist_takes_requests_and_lets_people_in() {
    let h = Harness::start().await;
    let blocked = email("blocked");
    let app = h
        .create_app(settings("waitlist", &["@team.dev"], &[&blocked]))
        .await;
    let ada = email("ada");
    let browser = h.browser(&app);
    assert!(
        browser
            .get("/sign-in")
            .await
            .body
            .contains("Join the waitlist")
    );
    assert_eq!(browser.get("/sign-up").await.path(), "/waitlist");

    let page = join(&browser, &ada).await;
    assert!(page.body.contains("on the list"), "{}", page.body);
    // Asking twice keeps one place, and waiting isn't being let in.
    join(&browser, &ada.to_uppercase()).await;
    assert_eq!(list(&h, &app, "waiting").await["total"], 1);
    assert!(h.inbox.to(&ada).is_empty());
    let page = browser.sign_in_with_code(&h.inbox, &ada).await;
    assert!(page.body.contains("Join the waitlist to be let in"));
    let page = join(&browser, &blocked).await;
    assert!(page.body.contains("can&#39;t be used") || page.body.contains("can't be used"));

    // Someone already let in gets their link from the same page.
    let teammate = format!("{}@team.dev", &email("pat")[..12]);
    let same = join(&browser, &teammate).await;
    assert!(same.body.contains("on the list"));
    invitation(&h.inbox, &teammate).await;

    assert_eq!(invite(&h, &app, &[&ada]).await["invited"], json!([ada]));
    assert!(
        h.inbox
            .to(&ada)
            .pop()
            .unwrap()
            .subject()
            .contains("ready to create")
    );
    let page = browser.get(&invitation(&h.inbox, &ada).await).await;
    assert_eq!(page.path(), "/sign-up");
    browser.sign_in_with_code(&h.inbox, &ada).await;
    assert_eq!(list(&h, &app, "joined").await["total"], 1);

    // Someone with an account hears so by email; the page says the same.
    let fresh = h.browser(&app);
    let before = h.inbox.to(&ada).len();
    assert!(join(&fresh, &ada).await.body.contains("on the list"));
    let mail = h.inbox.to(&ada);
    assert_eq!(mail.len(), before + 1);
    assert!(mail.last().unwrap().subject().contains("already have"));
}

#[tokio::test]
async fn open_apps_have_no_waitlist_page() {
    let h = Harness::start().await;
    let app = h.create_app(settings("public", &[], &[])).await;
    assert_eq!(h.browser(&app).get("/waitlist").await.path(), "/sign-up");
}

// ------------------------------------------------------------------ numbers

/// A user who signed up on `joined` and was active on `days`.
async fn person(db: &PgPool, app: &TestApp, joined: NaiveDate, days: &[NaiveDate]) {
    let id = format!("user_{}", uuid::Uuid::new_v4().simple());
    sqlx::query("INSERT INTO users (id, app_id, email, created_at, last_sign_in_at) VALUES ($1, $2, $1 || '@example.com', $3::date::timestamp AT TIME ZONE 'utc', now())")
        .bind(&id)
        .bind(&app.id)
        .bind(joined)
        .execute(db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO audit_log (app_id, user_id, action, at) VALUES ($1, $2, 'user.created', $3::date::timestamp AT TIME ZONE 'utc')")
        .bind(&app.id)
        .bind(&id)
        .bind(joined)
        .execute(db)
        .await
        .unwrap();
    for day in days {
        sqlx::query("INSERT INTO user_days (app_id, user_id, day) VALUES ($1, $2, $3)")
            .bind(&app.id)
            .bind(&id)
            .bind(day)
            .execute(db)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn the_overview_counts_who_is_new_who_returns_and_who_leaves() {
    let h = Harness::start().await;
    let app = h.create_app(settings("public", &[], &[])).await;
    let db = PgPool::connect(&std::env::var("AUTH_TEST_DATABASE_URL").unwrap())
        .await
        .unwrap();
    let month = |ago: u32| Utc::now().date_naive().with_day(1).unwrap() - Months::new(ago);
    // Signed up three months ago: one stays, one leaves and comes back, one
    // never returns. One more joined last month, and one long before.
    person(&db, &app, month(3), &[month(3), month(2), month(1)]).await;
    person(&db, &app, month(3), &[month(3), month(1) + Days::new(5)]).await;
    person(&db, &app, month(3), &[month(3)]).await;
    person(&db, &app, month(1), &[month(1), month(1) + Days::new(9)]).await;
    person(&db, &app, month(30), &[month(30)]).await;

    let path = format!("{}/overview?by=month", app.id);
    let body = admin(&h, reqwest::Method::GET, &path, None).await;
    let periods = body["periods"].as_array().unwrap();
    assert_eq!(periods.len(), 12);
    let at = |ago: usize| {
        let p = &periods[11 - ago];
        ["new", "returning", "back", "left_count"].map(|key| p[key].as_i64().unwrap())
    };
    assert_eq!(at(3), [3, 0, 0, 0]);
    assert_eq!(at(2), [0, 1, 0, 2]);
    assert_eq!(at(1), [1, 1, 1, 0]);
    // The month under way: nobody has left yet, since it isn't over.
    assert_eq!(at(0), [0, 0, 0, 0]);
    assert_eq!(periods[11]["complete"], false);
    assert_eq!(periods[0]["sign_ups_total"], 1);
    assert_eq!(periods[11]["sign_ups_total"], 5);

    // One month on: the three from three months ago (last month's sign-up
    // hasn't had a full month yet). Two months on: the same three.
    assert_eq!(
        body["retention"],
        json!([
            { "after": 1, "people": 3, "stayed": 1 },
            { "after": 2, "people": 3, "stayed": 2 },
        ])
    );
    for by in ["day", "week"] {
        let path = format!("{}/overview?by={by}", app.id);
        let body = admin(&h, reqwest::Method::GET, &path, None).await;
        let last = body["periods"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(last["sign_ups_total"], 5, "{by}");
    }
}

#[tokio::test]
async fn signing_in_is_counted_and_sorts_the_user_list() {
    let h = Harness::start().await;
    let app = h.create_app(settings("public", &[], &[])).await;
    let (first, second) = (email("first"), email("second"));
    let browser = h.browser(&app);
    browser.register(&h.inbox, &first, PASSWORD).await;
    h.browser(&app).register(&h.inbox, &second, PASSWORD).await;
    browser
        .post(
            "/sign-out",
            &[("csrf", &browser.get("/account").await.csrf())],
        )
        .await;
    browser.sign_in(&first, PASSWORD).await;

    let path = format!("{}/overview?by=day", app.id);
    let body = admin(&h, reqwest::Method::GET, &path, None).await;
    let today = body["periods"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(today["new"], 2);
    assert_eq!(today["sign_ins"], 3);

    let order = async |query: &str| {
        let path = format!("{}/users?{query}", app.id);
        let body = admin(&h, reqwest::Method::GET, &path, None).await;
        assert!(body["data"][0]["last_sign_in_at"].is_string());
        body["data"][0]["email"].as_str().unwrap().to_string()
    };
    assert_eq!(order("").await, second);
    assert_eq!(order("sort=signed_in").await, first);
    assert_eq!(order("sort=joined&order=asc").await, first);
}

// -------------------------------------------------------------- who is calling

#[tokio::test]
async fn a_visitor_cannot_fake_the_address_limits_count_by() {
    let h = Harness::start().await;
    let app = h.create_app(settings("waitlist", &[], &[])).await;
    let browser = h.browser(&app);
    let csrf = browser.get("/waitlist").await.csrf();
    // A new made-up address each time, ahead of the one the proxy adds.
    let mut refused = 0;
    for n in 0..12 {
        let response = browser
            .client
            .post(format!("{}/waitlist", app.origin))
            .header("x-forwarded-for", format!("10.0.0.{n}, 203.0.113.9"))
            .form(&[("csrf", csrf.as_str()), ("email", &email("bot"))])
            .send()
            .await
            .unwrap();
        let to = response
            .headers()
            .get("location")
            .map(|value| value.to_str().unwrap().to_string())
            .unwrap_or_default();
        refused += usize::from(to.contains("error=Too"));
    }
    assert_eq!(refused, 2, "ten are let through, then no more");
}
