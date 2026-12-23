//! Organizations: from inside the app, from its server, and in its tokens.

mod support;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use reqwest::Method;
use serde_json::{Value, json};
use support::{Harness, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn address(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..10];
    format!("{tag}{unique}@example.com")
}

fn settings() -> Value {
    let mut settings = default_settings();
    settings["pages"] = json!({
        "sign_in_url": "https://acme.example/sign-in",
        "sign_up_url": "https://acme.example/sign-up",
    });
    settings["organizations"] = json!({
        "enabled": true,
        "permissions": ["invoices:read", "invoices:write"],
        "roles": [
            { "key": "lead", "name": "Lead", "permissions": ["members:manage", "invoices:read"] },
            { "key": "finance", "name": "Finance", "permissions": ["invoices:write"] },
        ],
    });
    settings
}

struct Person<'a> {
    h: &'a Harness,
    app: &'a TestApp,
    id: String,
    token: String,
    refresh: String,
}

impl Person<'_> {
    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> (u16, Value) {
        let url = format!("{}/v1/me/organizations{path}", self.app.origin);
        let client = self.h.browser(self.app).client;
        let mut request = client.request(method, url).bearer_auth(&self.token);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        self.call(Method::GET, path, None).await
    }

    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        self.call(Method::POST, path, Some(body)).await
    }

    /// The `org` claim of a token made now.
    async fn org(&mut self) -> Value {
        let url = format!("{}/oauth/token", self.app.origin);
        let response = self.h.browser(self.app).client.post(url);
        let response = response
            .form(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", &self.refresh),
                ("client_id", &self.app.id),
                ("client_secret", &self.app.secret_key),
            ])
            .send()
            .await
            .unwrap();
        let body: Value = response.json().await.unwrap();
        self.token = body["access_token"].as_str().expect("refreshed").into();
        if let Some(next) = body["refresh_token"].as_str() {
            self.refresh = next.into();
        }
        claims(&self.token)["org"].clone()
    }
}

fn claims(token: &str) -> Value {
    let body = URL_SAFE_NO_PAD.decode(token.split('.').nth(1).unwrap());
    serde_json::from_slice(&body.unwrap()).unwrap()
}

async fn sign_in<'a>(h: &'a Harness, app: &'a TestApp, email: &str) -> Person<'a> {
    let url = format!("{}/v1/flow/password", app.origin);
    let request = h.browser(app).client.post(url).bearer_auth(&app.secret_key);
    let body = json!({ "identifier": email, "password": PASSWORD });
    let body: Value = request
        .json(&body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token: String = body["access_token"].as_str().expect("signed in").into();
    Person {
        h,
        app,
        id: claims(&token)["sub"].as_str().unwrap().into(),
        refresh: body["refresh_token"].as_str().unwrap().into(),
        token,
    }
}

async fn join<'a>(h: &'a Harness, app: &'a TestApp, email: &str) -> Person<'a> {
    h.browser(app).register(&h.inbox, email, PASSWORD).await;
    sign_in(h, app, email).await
}

async fn server(
    h: &Harness,
    app: &TestApp,
    method: Method,
    path: &str,
    body: Value,
) -> (u16, Value) {
    let url = format!("{}/v1{path}", app.origin);
    let client = h.browser(app).client;
    let mut request = client.request(method, url).bearer_auth(&app.secret_key);
    if !body.is_null() {
        request = request.json(&body);
    }
    let response = request.send().await.unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or(Value::Null))
}

fn code(answer: &(u16, Value)) -> &str {
    answer.1["error"]["code"].as_str().unwrap_or("none")
}

#[tokio::test]
async fn someone_makes_one_and_their_token_says_so() {
    let h = Harness::start().await;
    let app = h.create_app(settings()).await;
    let mut pat = join(&h, &app, &address("pat")).await;
    assert_eq!(pat.org().await, Value::Null, "in none to begin with");

    let (status, made) = pat.post("", json!({ "name": "Acme  Inc" })).await;
    assert_eq!(status, 200, "{made}");
    assert_eq!(
        (&made["name"], &made["slug"], &made["role"]),
        (&json!("Acme Inc"), &json!("acme-inc"), &json!("admin"))
    );
    let org = pat.org().await;
    assert_eq!((&org["id"], &org["role"]), (&made["id"], &json!("admin")));
    let all = [
        "organization:manage",
        "members:manage",
        "invoices:read",
        "invoices:write",
    ];
    assert_eq!(org["permissions"], json!(all));

    // A second with the same name gets a short name of its own.
    let (_, second) = pat.post("", json!({ "name": "Acme Inc" })).await;
    assert_ne!(second["slug"], "acme-inc");
    assert_eq!(
        pat.org().await["id"],
        second["id"],
        "working in the new one"
    );
    let taken = pat
        .post("", json!({ "name": "Other", "slug": "acme-inc" }))
        .await;
    assert_eq!(code(&taken), "slug_taken");

    let first = json!({ "organization_id": made["id"] });
    assert_eq!(pat.post("/switch", first).await.0, 200);
    assert_eq!(pat.org().await["id"], made["id"]);
    // The next sign-in starts where they left off.
    let (_, who) = server(
        &h,
        &app,
        Method::GET,
        &format!("/users/{}", pat.id),
        Value::Null,
    )
    .await;
    let mut again = sign_in(&h, &app, who["email"].as_str().unwrap()).await;
    assert_eq!(again.org().await["id"], made["id"]);
    let nowhere = json!({ "organization_id": null });
    assert_eq!(pat.post("/switch", nowhere).await.0, 200);
    assert_eq!(pat.org().await, Value::Null);
    assert_eq!(
        again.org().await["id"],
        made["id"],
        "each sign-in has its own"
    );
}

#[tokio::test]
async fn an_invitation_works_only_for_its_address() {
    let h = Harness::start().await;
    let mut only_invited = settings();
    only_invited["restrictions"] = json!({ "mode": "restricted" });
    let app = h.create_app(settings()).await;
    let pat = join(&h, &app, &address("pat")).await;
    let eve = join(&h, &app, &address("eve")).await;
    h.put_settings(&app, only_invited).await;
    let (_, made) = pat.post("", json!({ "name": "Acme" })).await;
    let id = made["id"].as_str().unwrap();

    let new = address("New");
    let body = json!({ "emails": [new, "nonsense"], "role": "finance" });
    let (status, sent) = pat.post(&format!("/{id}/invitations"), body).await;
    assert_eq!(status, 200, "{sent}");
    let new = new.to_lowercase();
    assert_eq!(sent["invited"], json!([new]));
    assert_eq!(sent["skipped"][0]["email"], "nonsense");

    let mail = h.inbox.to(&new).pop().expect("an email");
    assert_eq!(mail.subject(), "Join Acme on Demo");
    let link = app_link(&h, &new);
    assert!(
        link.starts_with("https://acme.example/sign-up?invite="),
        "{link}"
    );
    let token = link.split("invite=").nth(1).unwrap().to_string();

    let options = format!("/flow/options?invite={token}");
    let (_, options) = server(&h, &app, Method::GET, &options, Value::Null).await;
    assert_eq!(
        (&options["invited_email"], &options["invited_to"]),
        (&json!(new), &json!("Acme"))
    );

    // Someone it was forwarded to gets nowhere.
    let accept = json!({ "token": token, "accept": true });
    let forwarded = eve.post("/answer", accept.clone()).await;
    assert_eq!(code(&forwarded), "invitation_not_yours");
    assert_eq!(eve.get(&format!("/{id}")).await.0, 404);

    // The app is invitation-only; this counts as one.
    let mut nia = join(&h, &app, &new).await;
    assert_eq!(
        nia.get("").await.1["invitations"][0]["organization_name"],
        "Acme"
    );
    // Without a confirmed address, only the emailed link will do.
    sqlx::query("UPDATE users SET email_verified = false WHERE id = $1")
        .bind(&nia.id)
        .execute(&h.db)
        .await
        .unwrap();
    assert_eq!(nia.get("").await.1["invitations"], json!([]));
    assert_eq!(nia.post("/answer", accept.clone()).await.0, 200);
    let org = nia.org().await;
    assert_eq!(
        (&org["role"], &org["permissions"]),
        (&json!("finance"), &json!(["invoices:write"]))
    );
    assert_eq!(code(&nia.post("/answer", accept).await), "invitation_gone");

    // People who have an account go to sign in.
    let known = eve_address(&h, &app, &eve).await;
    let body = json!({ "emails": [known] });
    pat.post(&format!("/{id}/invitations"), body).await;
    let link = app_link(&h, &known);
    assert!(
        link.starts_with("https://acme.example/sign-in?invite="),
        "{link}"
    );
    let (_, waiting) = eve.get("").await;
    let invitation = &waiting["invitations"][0]["id"];
    let no = json!({ "invitation_id": invitation, "accept": false });
    assert_eq!(eve.post("/answer", no).await.0, 200);
    assert_eq!(eve.get("").await.1["data"], json!([]));
}

/// The newest link in someone's inbox to the app's own page.
fn app_link(h: &Harness, address: &str) -> String {
    let mail = h.inbox.to(address).pop().expect("an email");
    let text = mail.data.replace("=\r\n", "").replace("=3D", "=");
    let at = text.find("https://acme.example/").expect("a link");
    text[at..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || ":/.-_?=&%".contains(*c))
        .collect()
}

async fn eve_address(h: &Harness, app: &TestApp, eve: &Person<'_>) -> String {
    let path = format!("/users/{}", eve.id);
    let (_, who) = server(h, app, Method::GET, &path, Value::Null).await;
    who["email"].as_str().unwrap().into()
}

#[tokio::test]
async fn a_role_decides_what_someone_can_do() {
    let h = Harness::start().await;
    let app = h.create_app(settings()).await;
    let pat = join(&h, &app, &address("pat")).await;
    let mut lee = join(&h, &app, &address("lee")).await;
    let mia = join(&h, &app, &address("mia")).await;
    let out = join(&h, &app, &address("out")).await;
    let (_, made) = pat.post("", json!({ "name": "Acme" })).await;
    let id = made["id"].as_str().unwrap().to_string();
    let members = format!("/organizations/{id}/members");
    for (who, role) in [(&lee, "lead"), (&mia, "member")] {
        let body = json!({ "user_id": who.id, "role": role });
        assert_eq!(server(&h, &app, Method::POST, &members, body).await.0, 204);
    }

    // A plain member sees who's there and changes nothing.
    let (status, seen) = mia.get(&format!("/{id}")).await;
    assert_eq!((status, &seen["total_members"]), (200, &json!(3)));
    assert_eq!(seen["can"]["manage_members"], false);
    let rename = json!({ "name": "Mine" });
    let role = |person: &Person| format!("/{id}/members/{}/role", person.id);
    let take = |person: &Person| format!("/{id}/members/{}/remove", person.id);
    let one = format!("/{id}");
    assert_eq!(code(&mia.post(&one, rename.clone()).await), "not_allowed");
    let up = json!({ "role": "admin" });
    assert_eq!(
        code(&mia.post(&role(&mia), up.clone()).await),
        "not_allowed"
    );
    let more = json!({ "emails": [address("x")] });
    let invite = format!("/{id}/invitations");
    assert_eq!(code(&mia.post(&invite, more).await), "not_allowed");

    // A lead manages people, up to what they have themselves.
    assert_eq!(
        code(&lee.post(&role(&lee), up.clone()).await),
        "not_allowed"
    );
    assert_eq!(
        code(&lee.post(&role(&mia), up.clone()).await),
        "not_allowed"
    );
    let finance = json!({ "role": "finance" });
    assert_eq!(code(&lee.post(&role(&mia), finance).await), "not_allowed");
    let above = json!({ "emails": [address("x")], "role": "admin" });
    assert_eq!(code(&lee.post(&invite, above).await), "not_allowed");
    assert_eq!(code(&lee.post(&take(&pat), json!({})).await), "not_allowed");
    assert_eq!(
        lee.post(&role(&mia), json!({ "role": "lead" })).await.0,
        200
    );
    assert_eq!(code(&lee.post(&one, rename.clone()).await), "not_allowed");

    // Someone outside can't tell it's there.
    for path in [one.clone(), format!("/{id}/leave")] {
        assert_eq!(out.post(&path, rename.clone()).await.0, 404);
    }
    let body = json!({ "organization_id": id });
    assert_eq!(out.post("/switch", body.clone()).await.0, 404);

    // Taken out, they lose it from their next token.
    lee.post("/switch", body).await;
    assert_eq!(lee.org().await["role"], "lead");
    assert_eq!(pat.post(&take(&lee), json!({})).await.0, 200);
    assert_eq!(lee.org().await, Value::Null);
    assert_eq!(lee.get(&one).await.0, 404);

    // The only admin has to hand it over before going.
    let leave = format!("/{id}/leave");
    assert_eq!(code(&pat.post(&leave, json!({})).await), "last_admin");
    let down = json!({ "role": "member" });
    assert_eq!(code(&pat.post(&role(&pat), down).await), "last_admin");
    let client = h.browser(&app).client;
    let gone = client
        .post(format!("{}/v1/me/delete", app.origin))
        .bearer_auth(&pat.token)
        .json(&json!({ "confirm": "delete" }))
        .send()
        .await
        .unwrap();
    assert_eq!(gone.status(), 400);
    assert!(gone.text().await.unwrap().contains("only admin of Acme"));
    assert_eq!(pat.post(&role(&mia), up).await.0, 200);
    assert_eq!(pat.post(&leave, json!({})).await.0, 200);

    let wrong = json!({ "confirm": "acme?" });
    let delete = format!("/{id}/delete");
    assert_eq!(code(&mia.post(&delete, wrong).await), "not_confirmed");
    assert_eq!(mia.post(&delete, json!({ "confirm": "Acme" })).await.0, 200);
    assert_eq!(mia.get(&one).await.0, 404);
}

#[tokio::test]
async fn two_admins_cant_both_go_at_once() {
    let h = Harness::start().await;
    let app = h.create_app(settings()).await;
    let pat = join(&h, &app, &address("pat")).await;
    let lee = join(&h, &app, &address("lee")).await;
    let (_, made) = pat.post("", json!({ "name": "Acme" })).await;
    let id = made["id"].as_str().unwrap();
    let body = json!({ "user_id": lee.id, "role": "admin" });
    server(
        &h,
        &app,
        Method::POST,
        &format!("/organizations/{id}/members"),
        body,
    )
    .await;
    let leave = format!("/{id}/leave");
    let (a, b) = tokio::join!(pat.post(&leave, json!({})), lee.post(&leave, json!({})));
    let mut statuses = [a.0, b.0];
    statuses.sort();
    assert_eq!(statuses, [200, 400], "one of them stays");
}

#[tokio::test]
async fn the_server_and_the_dashboard_manage_them() {
    let h = Harness::start().await;
    let app = h.create_app(settings()).await;
    let other = h.create_app(settings()).await;
    let pat = join(&h, &app, &address("pat")).await;
    let hook = h
        .call_admin(
            Method::POST,
            &format!("/apps/{}/webhooks", app.id),
            Some(json!({ "url": "http://127.0.0.1:9/hook", "events": [] })),
        )
        .await;
    assert!(hook.0 < 300, "{}", hook.1);

    let body = json!({
        "name": "Acme", "created_by": pat.id,
        "public_metadata": { "plan": "pro" }, "private_metadata": { "crm": 7 },
    });
    let (status, made) = server(&h, &app, Method::POST, "/organizations", body).await;
    assert_eq!((status, &made["members"]), (201, &json!(1)), "{made}");
    let id = made["id"].as_str().unwrap();
    let one = format!("/organizations/{id}");
    let by_slug = server(&h, &app, Method::GET, "/organizations/acme", Value::Null).await;
    assert_eq!(by_slug.1["private_metadata"]["crm"], 7);
    let (_, mine) = pat.get("").await;
    assert_eq!(mine["data"][0]["public_metadata"]["plan"], "pro");
    assert!(
        !mine.to_string().contains("private_metadata"),
        "only for servers"
    );

    // Another app's key finds nothing, and neither does no key.
    for method in [Method::GET, Method::DELETE] {
        let answer = server(&h, &other, method, &one, Value::Null).await;
        assert_eq!(answer.0, 404);
    }
    let bare = h.browser(&app).client;
    let bare = bare.get(format!("{}/v1/organizations", app.origin)).send();
    assert_eq!(bare.await.unwrap().status(), 401);

    let base = format!("/apps/{}/organizations", app.id);
    let (_, list) = h
        .call_admin(Method::GET, &format!("{base}?query=ACM"), None)
        .await;
    assert_eq!(
        (&list["total"], &list["data"][0]["id"]),
        (&json!(1), &json!(id))
    );
    let renamed = json!({ "name": "Acme Two" });
    let (status, new) = h
        .call_admin(Method::PATCH, &format!("{base}/{id}"), Some(renamed))
        .await;
    assert_eq!(
        (status, &new["name"], &new["slug"]),
        (200, &json!("Acme Two"), &json!("acme"))
    );
    // The app can leave one with nobody in charge.
    let out = format!("{base}/{id}/members/{}", pat.id);
    assert_eq!(h.call_admin(Method::DELETE, &out, None).await.0, 204);
    let gone = server(&h, &app, Method::DELETE, &one, Value::Null).await;
    assert_eq!(gone.0, 204);

    let events: Vec<String> = sqlx::query_scalar(
        "SELECT d.event FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id \
         WHERE e.app_id = $1 AND d.event LIKE 'organization%' ORDER BY d.created_at, d.event",
    )
    .bind(&app.id)
    .fetch_all(&h.db)
    .await
    .unwrap();
    assert_eq!(
        events,
        [
            "organization.created",
            "organization.member_added",
            "organization.updated",
            "organization.member_removed",
            "organization.deleted",
        ]
    );
}

#[tokio::test]
async fn an_app_that_never_turned_them_on_has_none() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = join(&h, &app, &address("pat")).await;
    assert_eq!(pat.get("").await.1["enabled"], false);
    let made = pat.post("", json!({ "name": "Acme" })).await;
    assert_eq!(code(&made), "organizations_off");

    // Without a page of the app's own, an invitation has nowhere to go.
    let mut no_page = settings();
    no_page["pages"] = json!({});
    h.put_settings(&app, no_page).await;
    let (_, made) = pat.post("", json!({ "name": "Acme" })).await;
    let invite = format!("/{}/invitations", made["id"].as_str().unwrap());
    let sent = pat.post(&invite, json!({ "emails": [address("x")] })).await;
    assert_eq!(code(&sent), "no_sign_in_page");
}

fn with_groups() -> Value {
    let mut settings = settings();
    settings["organizations"]["email_domains"] = json!(true);
    settings["organizations"]["teams"] = json!(true);
    settings
}

fn unique_domain() -> String {
    format!(
        "d{}.example",
        &uuid::Uuid::new_v4().simple().to_string()[..10]
    )
}

#[tokio::test]
async fn people_join_by_the_domain_of_their_address() {
    let h = Harness::start().await;
    let app = h.create_app(with_groups()).await;
    let boss = join(&h, &app, &address("boss")).await;
    let acme = boss.post("", json!({ "name": "Acme" })).await.1;
    let at = |rest: &str| format!("/{}{rest}", acme["id"].as_str().unwrap());
    let ours = unique_domain();

    assert_eq!(
        code(
            &boss
                .post(&at("/domains"), json!({ "domain": "gmail.com" }))
                .await
        ),
        "open_domain"
    );
    let (status, made) = boss
        .post(
            &at("/domains"),
            json!({ "domain": ours, "mode": "join", "role": "finance" }),
        )
        .await;
    assert_eq!(status, 200, "{made}");
    let verify = at(&format!("/domains/{}/verify", made["id"].as_str().unwrap()));

    // Asked for isn't proved: nobody joins yet.
    assert_eq!(
        code(&boss.post(&verify, json!({})).await),
        "record_not_found"
    );
    let early = join(&h, &app, &format!("early@{ours}")).await;
    assert_eq!(early.get("").await.1["data"], json!([]));

    let record = &made["record"];
    h.fake.set_next(
        &format!("dns:{}", record["name"].as_str().unwrap()),
        record["value"].clone(),
    );
    let (status, proved) = boss.post(&verify, json!({})).await;
    assert_eq!(status, 200, "{proved}");
    assert!(proved["verified_at"].is_string() && proved["record"].is_null());

    // New people are in at once, with that role, and working there.
    let mut sam = join(&h, &app, &format!("sam@{ours}")).await;
    let org = sam.org().await;
    assert_eq!((&org["id"], &org["role"]), (&acme["id"], &json!("finance")));
    // Someone from before joins the next time they sign in.
    let early = sign_in(&h, &app, &format!("early@{ours}")).await;
    assert_eq!(early.get("").await.1["data"][0]["id"], acme["id"]);
    // Close isn't the same.
    let near = join(&h, &app, &format!("pat@sub.{ours}")).await;
    assert_eq!(near.get("").await.1["data"], json!([]));

    // Taken out means out, however often they sign in.
    let out = at(&format!("/members/{}/remove", sam.id));
    assert_eq!(boss.post(&out, json!({})).await.0, 200);
    let sam = sign_in(&h, &app, &format!("sam@{ours}")).await;
    assert_eq!(sam.get("").await.1["data"], json!([]));

    // Nobody else can have it too.
    let rival = join(&h, &app, &address("rival")).await;
    let theirs = rival.post("", json!({ "name": "Rival" })).await.1;
    let theirs = theirs["id"].as_str().unwrap();
    let second = rival
        .post(&format!("/{theirs}/domains"), json!({ "domain": ours }))
        .await
        .1;
    let record = &second["record"];
    h.fake.set_next(
        &format!("dns:{}", record["name"].as_str().unwrap()),
        record["value"].clone(),
    );
    let path = format!(
        "/{theirs}/domains/{}/verify",
        second["id"].as_str().unwrap()
    );
    assert_eq!(code(&rival.post(&path, json!({})).await), "domain_taken");
}

#[tokio::test]
async fn an_address_that_isnt_proved_joins_nothing() {
    let h = Harness::start().await;
    let app = h.create_app(with_groups()).await;
    let boss = join(&h, &app, &address("boss")).await;
    let acme = boss.post("", json!({ "name": "Acme" })).await.1;
    let base = format!("/{}/domains", acme["id"].as_str().unwrap());
    let ours = unique_domain();
    let made = boss
        .post(&base, json!({ "domain": ours, "mode": "suggest" }))
        .await
        .1;
    let record = &made["record"];
    h.fake.set_next(
        &format!("dns:{}", record["name"].as_str().unwrap()),
        record["value"].clone(),
    );
    let path = format!("{base}/{}/verify", made["id"].as_str().unwrap());
    assert_eq!(boss.post(&path, json!({})).await.0, 200);

    let liar = join(&h, &app, &format!("ceo@{ours}")).await;
    let proved = async |yes: bool| {
        sqlx::query("UPDATE users SET email_verified = $2 WHERE id = $1")
            .bind(&liar.id)
            .bind(yes)
            .execute(&h.db)
            .await
            .unwrap();
    };
    proved(false).await;
    let list = liar.get("").await.1;
    assert_eq!(
        (&list["data"], &list["suggestions"]),
        (&json!([]), &json!([]))
    );
    let take = format!("/{}/join", acme["id"].as_str().unwrap());
    assert_eq!(liar.post(&take, json!({})).await.0, 404);

    // Proved, it's an offer they can take up.
    proved(true).await;
    let list = liar.get("").await.1;
    assert_eq!(list["suggestions"][0]["organization_name"], "Acme");
    assert_eq!(liar.post(&take, json!({})).await.0, 200);
    let list = liar.get("").await.1;
    assert_eq!(
        (&list["active"], &list["suggestions"]),
        (&acme["id"], &json!([]))
    );
}

#[tokio::test]
async fn teams_are_in_the_token_of_whoever_is_in_them() {
    let h = Harness::start().await;
    let app = h.create_app(with_groups()).await;
    let boss = join(&h, &app, &address("boss")).await;
    let mut sam = join(&h, &app, &address("sam")).await;
    let acme = boss.post("", json!({ "name": "Acme" })).await.1;
    let id = acme["id"].as_str().unwrap();
    let team = boss
        .post(&format!("/{id}/teams"), json!({ "name": "Design Crew" }))
        .await
        .1;
    assert_eq!(team["slug"], "design-crew");
    let path = format!("/{id}/teams/design-crew/members");
    let sams = json!({ "user_id": sam.id, "inside": true });
    assert_eq!(code(&boss.post(&path, sams.clone()).await), "not_a_member");

    let add = json!({ "user_id": sam.id });
    let members = format!("/organizations/{id}/members");
    assert_eq!(server(&h, &app, Method::POST, &members, add).await.0, 204);
    assert_eq!(boss.post(&path, sams).await.0, 200);
    assert_eq!(
        sam.post("/switch", json!({ "organization_id": id }))
            .await
            .0,
        200
    );
    assert_eq!(sam.org().await["teams"], json!(["design-crew"]));
    // Their page of it has the teams for everyone, the domains for who may change them.
    let page = sam.get(&format!("/{id}")).await.1;
    assert_eq!(page["teams"][0]["name"], "Design Crew");
    assert!(page["domains"].is_null());
    assert_eq!(boss.get(&format!("/{id}")).await.1["domains"], json!([]));
    // A plain member can look, not change.
    assert_eq!(
        sam.get(&format!("/{id}/teams")).await.1["data"][0]["members"],
        1
    );
    assert_eq!(
        code(
            &sam.post(&format!("/{id}/teams"), json!({ "name": "Mine" }))
                .await
        ),
        "not_allowed"
    );
    // Another organization's admin can't see it at all.
    let rival = join(&h, &app, &address("rival")).await;
    rival.post("", json!({ "name": "Rival" })).await;
    assert_eq!(rival.get(&format!("/{id}/teams")).await.0, 404);

    // Out of the organization is out of its teams.
    let gone = format!("{members}/{}", sam.id);
    assert_eq!(
        server(&h, &app, Method::DELETE, &gone, Value::Null).await.0,
        204
    );
    let teams = server(
        &h,
        &app,
        Method::GET,
        &format!("/organizations/{id}/teams"),
        Value::Null,
    )
    .await;
    assert_eq!(teams.1["data"][0]["members"], 0);
}
