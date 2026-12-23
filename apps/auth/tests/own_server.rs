//! What an app's own server and people can do: check sign-ups and sign-ins,
//! bring users over, act as a user, try things with test users, and keep a
//! copy of the log.

mod support;

use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::post;
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use multivrs_auth::webhooks;
use reqwest::Method;
use serde_json::{Value, json};
use support::{Harness, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

fn address(tag: &str) -> String {
    let unique = &uuid::Uuid::new_v4().simple().to_string()[..10];
    format!("{tag}{unique}@example.com")
}

/// Everything someone's own server was asked, and what it says back.
#[derive(Clone, Default)]
struct Theirs {
    asked: Arc<Mutex<Vec<(HeaderMap, String)>>>,
    answer: Arc<Mutex<(u16, Value)>>,
}

impl Theirs {
    async fn start() -> (Self, String) {
        let theirs = Self::default();
        theirs.says(200, json!({ "allow": true }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/ask", listener.local_addr().unwrap());
        let router = Router::new()
            .route("/ask", post(Self::answer))
            .with_state(theirs.clone());
        tokio::spawn(async move { axum::serve(listener, router).await });
        (theirs, url)
    }

    async fn answer(
        State(theirs): State<Self>,
        headers: HeaderMap,
        body: String,
    ) -> (axum::http::StatusCode, Json<Value>) {
        theirs.asked.lock().unwrap().push((headers, body));
        let (status, body) = theirs.answer.lock().unwrap().clone();
        (status.try_into().unwrap(), Json(body))
    }

    fn says(&self, status: u16, answer: Value) {
        *self.answer.lock().unwrap() = (status, answer);
    }

    fn count(&self) -> usize {
        self.asked.lock().unwrap().len()
    }

    /// The last thing asked, once its signature is checked.
    fn last(&self, secret: &str) -> Value {
        let (headers, body) = self.asked.lock().unwrap().last().unwrap().clone();
        let header = |name: &str| headers[name].to_str().unwrap().to_string();
        let at = header("webhook-timestamp").parse().unwrap();
        let signed = webhooks::sign(secret, &header("webhook-id"), at, &body).unwrap();
        assert_eq!(header("webhook-signature"), signed);
        serde_json::from_str(&body).unwrap()
    }
}

async fn flow(h: &Harness, app: &TestApp, step: &str, body: Value) -> (u16, Value) {
    let url = format!("{}/v1/flow/{step}", app.origin);
    let request = h.browser(app).client.post(url).bearer_auth(&app.secret_key);
    let response = request.json(&body).send().await.unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

async fn call(
    h: &Harness,
    app: &TestApp,
    key: &str,
    method: Method,
    path: &str,
    body: Value,
) -> (u16, Value) {
    let url = format!("{}/v1{path}", app.origin);
    let request = h.browser(app).client.request(method, url).bearer_auth(key);
    let response = request.json(&body).send().await.unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or(Value::Null))
}

async fn server(
    h: &Harness,
    app: &TestApp,
    method: Method,
    path: &str,
    body: Value,
) -> (u16, Value) {
    call(h, app, &app.secret_key, method, path, body).await
}

fn claims(token: &Value) -> Value {
    let body = token.as_str().expect("a token").split('.').nth(1).unwrap();
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).unwrap()).unwrap()
}

fn message(answer: &(u16, Value)) -> &str {
    answer.1["error"]["message"].as_str().unwrap_or_default()
}

/// Sign up and in, the way an app's own form does.
async fn join(h: &Harness, app: &TestApp, email: &str) -> Value {
    let new = json!({ "email": email, "password": PASSWORD, "name": "Pat" });
    let (status, body) = flow(h, app, "sign-up", new).await;
    assert_eq!(status, 200, "{body}");
    let code = h.inbox.code(email, "verification").await;
    let proof = json!({ "email": email, "code": code });
    let (status, body) = flow(h, app, "email/verify", proof).await;
    assert_eq!(status, 200, "{body}");
    body
}

#[tokio::test]
async fn their_server_decides_who_signs_up() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (theirs, url) = Theirs::start().await;
    let hooks = format!("/apps/{}/hooks", app.id);
    let save = async |kind: &str, body: Value| {
        h.call_admin(Method::PUT, &format!("{hooks}/{kind}"), Some(body))
            .await
    };
    let (status, made) = save("sign_up", json!({ "url": url })).await;
    assert_eq!(status, 200, "{made}");
    let secret = made["secret"].as_str().unwrap();

    // It says yes, with something for the new user.
    let given = json!({ "name": "Pat Lee", "public_metadata": { "plan": "pro" } });
    theirs.says(200, json!({ "allow": true, "user": given }));
    let pat = address("pat");
    let id = claims(&join(&h, &app, &pat).await["access_token"])["sub"].clone();
    let asked = theirs.last(secret);
    assert_eq!(asked["type"], "before.sign_up");
    assert_eq!(
        (&asked["data"]["email"], &asked["data"]["method"]),
        (&json!(pat), &json!("password"))
    );
    let path = format!("/users/{}", id.as_str().unwrap());
    let user = server(&h, &app, Method::GET, &path, Value::Null).await.1;
    assert_eq!(
        (&user["name"], &user["public_metadata"]["plan"]),
        (&json!("Pat Lee"), &json!("pro"))
    );

    // It says no, in its own words, whichever way they come.
    theirs.says(200, json!({ "allow": false, "message": "Staff only." }));
    let sam = address("sam");
    let new = json!({ "email": sam, "password": PASSWORD });
    let answer = flow(&h, &app, "sign-up", new).await;
    assert_eq!((answer.0, message(&answer)), (400, "Staff only."));
    let page = h.browser(&app).sign_up(&sam, PASSWORD).await;
    assert!(page.body.contains("Staff only."), "{}", page.body);
    let answer = {
        flow(&h, &app, "code", json!({ "email": sam })).await;
        let code = h.inbox.code(&sam, "sign-in").await;
        flow(
            &h,
            &app,
            "code/verify",
            json!({ "email": sam, "code": code }),
        )
        .await
    };
    assert_eq!((answer.0, message(&answer)), (400, "Staff only."));
    let made: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE email = $1")
        .bind(&sam)
        .fetch_one(&h.db)
        .await
        .unwrap();
    assert_eq!(made, 0);

    // Broken, it keeps people out unless told otherwise.
    theirs.says(500, json!({}));
    let new = json!({ "email": sam, "password": PASSWORD });
    assert_eq!(flow(&h, &app, "sign-up", new).await.0, 400);
    let (_, again) = save("sign_up", json!({ "url": url, "let_in": true })).await;
    assert!(again["secret"].is_null(), "shown once");
    join(&h, &app, &sam).await;
    let listed = h.call_admin(Method::GET, &hooks, None).await.1;
    assert_eq!(listed["data"][0]["last_error"], "It answered with 500.");
}

#[tokio::test]
async fn their_server_decides_who_signs_in() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = address("pat");
    join(&h, &app, &pat).await;
    let (theirs, url) = Theirs::start().await;
    let path = format!("/apps/{}/hooks/sign_in", app.id);
    let made = h
        .call_admin(Method::PUT, &path, Some(json!({ "url": url })))
        .await
        .1;
    let secret = made["secret"].as_str().unwrap();

    theirs.says(
        200,
        json!({ "allow": false, "message": "Pay your bill first." }),
    );
    let enter = json!({ "identifier": pat, "password": PASSWORD });
    let answer = flow(&h, &app, "password", enter.clone()).await;
    assert_eq!((answer.0, message(&answer)), (400, "Pay your bill first."));
    assert_eq!(theirs.last(secret)["data"]["user"]["email"], json!(pat));
    let browser = h.browser(&app);
    let page = browser.sign_in(&pat, PASSWORD).await;
    assert!(page.body.contains("Pay your bill first."), "{}", page.body);
    assert_ne!(browser.get("/account").await.path(), "/account");

    // A wrong password is ours to refuse, before asking.
    let before = theirs.count();
    let wrong = json!({ "identifier": pat, "password": "not-this-one" });
    assert_eq!(flow(&h, &app, "password", wrong).await.0, 400);
    assert_eq!(theirs.count(), before);

    theirs.says(200, json!({ "allow": true }));
    assert_eq!(
        flow(&h, &app, "password", enter).await.1["status"],
        "signed_in"
    );
}

#[tokio::test]
async fn people_come_over_with_their_passwords() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (theirs, url) = Theirs::start().await;
    let hook = Some(json!({ "url": url }));
    h.call_admin(Method::POST, &format!("/apps/{}/webhooks", app.id), hook)
        .await;
    let hashes = [
        "$2b$05$BPdQ3aBsJC0PnnauPS6CwOq0.p0DKIcm50YWxQ5RSNJPyZC0tIuMi",
        "4ce905a9c650a1921cfc1ba340ecc14b:c0ca58c1fdddd0df78f0b827891f5c70ac37ed2148c730174131c906dd752e1969ecb3f55a265deae79aa21d21dbd223344035171ec8cf1eae8c472aa3e4c25f",
    ];
    let people: Vec<String> = hashes.iter().map(|_| address("old")).collect();
    let mut users: Vec<Value> = std::iter::zip(&people, hashes)
        .enumerate()
        .map(|(n, (email, hash))| {
            json!({
                "external_id": format!("old-{n}"),
                "email": email,
                "email_verified": true,
                "password_hash": hash,
                "created_at": "2024-02-03T04:05:06Z",
                "identities": [{ "provider": "google", "subject": format!("{email}-g") }],
            })
        })
        .collect();
    users.push(json!({ "email": people[0] }));
    users.push(json!({ "email": address("x"), "password_hash": "hunter2" }));
    users.push(json!({ "email": "nope", "typo": true }));
    let body = json!({ "users": users });
    let (status, done) = server(&h, &app, Method::POST, "/users/import", body.clone()).await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["created"].as_array().unwrap().len(), 2, "{done}");
    let skipped: Vec<_> = done["skipped"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| &s["index"])
        .collect();
    assert_eq!(skipped, [2, 3, 4]);
    // Sending the same list twice adds nobody twice.
    let again = server(&h, &app, Method::POST, "/users/import", body)
        .await
        .1;
    assert_eq!(again["created"], json!([]));

    for (n, email) in people.iter().enumerate() {
        let enter = json!({ "identifier": email, "password": PASSWORD });
        // Once with the old hash, then with ours.
        for _ in 0..2 {
            let (status, body) = flow(&h, &app, "password", enter.clone()).await;
            assert_eq!(status, 200, "{body}");
        }
        let (id, secret): (String, String) = sqlx::query_as(
            "SELECT u.external_id, i.secret FROM users u JOIN identities i ON i.user_id = u.id \
             WHERE u.email = $1 AND i.kind = 'password'",
        )
        .bind(email)
        .fetch_one(&h.db)
        .await
        .unwrap();
        assert_eq!(id, format!("old-{n}"));
        assert!(secret.starts_with("$argon2id$v=19$m=19456"), "{secret}");
    }
    let told: Vec<String> = sqlx::query_scalar(
        "SELECT d.event FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE e.app_id = $1",
    )
    .bind(&app.id)
    .fetch_all(&h.db)
    .await
    .unwrap();
    assert!(
        told.iter().all(|event| event == "session.created"),
        "{told:?}"
    );
    drop(theirs);
}

#[tokio::test]
async fn support_sees_what_a_user_sees_and_changes_nothing() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let pat = address("pat");
    let own = claims(&join(&h, &app, &pat).await["access_token"]);
    let id = own["sub"].as_str().unwrap();
    let seen = async || -> Option<chrono::DateTime<chrono::Utc>> {
        sqlx::query_scalar("SELECT last_sign_in_at FROM users WHERE id = $1")
            .bind(id)
            .fetch_one(&h.db)
            .await
            .unwrap()
    };
    let before = seen().await;
    let path = format!("/users/{id}/act-as");
    assert_eq!(
        server(&h, &app, Method::POST, &path, json!({})).await.0,
        400
    );
    let body = json!({ "actor": "ada@support", "session_minutes": 30 });
    let (status, made) = server(&h, &app, Method::POST, &path, body.clone()).await;
    assert_eq!(status, 200, "{made}");

    let (_, body_in) = flow(&h, &app, "token", json!({ "token": made["token"] })).await;
    let token = &body_in["access_token"];
    let acting = claims(token);
    assert_eq!(
        (&acting["sub"], &acting["act"]["sub"]),
        (&json!(id), &json!("ada@support"))
    );
    assert!(own["act"].is_null());
    let key = token.as_str().unwrap();
    assert_eq!(
        call(&h, &app, key, Method::GET, "/me", Value::Null).await.0,
        200
    );
    for (path, body) in [
        ("/me/profile", json!({ "name": "Hacked" })),
        (
            "/me/password",
            json!({ "new_password": "another-long-one-9" }),
        ),
        ("/me/sessions/end-others", json!({})),
        ("/me/delete", json!({ "confirm": "delete" })),
    ] {
        let answer = call(&h, &app, key, Method::POST, path, body).await;
        assert_eq!(answer.1["error"]["code"], "acting", "{path}: {answer:?}");
    }
    // Over when it was said to be, and never counted as them.
    let (minutes, actor): (f64, String) = sqlx::query_as(
        "SELECT extract(epoch FROM max_expires_at - now())::float8 / 60, actor FROM sessions WHERE id = $1",
    )
    .bind(acting["sid"].as_str().unwrap())
    .fetch_one(&h.db)
    .await
    .unwrap();
    assert!(
        (28.0..=30.0).contains(&minutes) && actor == "ada@support",
        "{minutes}"
    );
    assert_eq!(seen().await, before);

    // The same on our pages, where forms do nothing either.
    let made = server(&h, &app, Method::POST, &path, body).await.1;
    let browser = h.browser(&app);
    let link = made["url"]
        .as_str()
        .unwrap()
        .strip_prefix(&*app.origin)
        .unwrap();
    let page = browser.get(link).await;
    let form = [
        ("csrf", &*page.csrf()),
        ("token", made["token"].as_str().unwrap()),
    ];
    let page = browser.post("/sign-in/link", &form).await;
    assert_eq!(page.path(), "/account", "{}", page.body);
    let form = [("csrf", &*page.csrf()), ("name", "Hacked")];
    let page = browser.post("/account/profile", &form).await;
    assert!(
        page.body.contains("signed in as someone else"),
        "{}",
        page.body
    );
    let user = server(&h, &app, Method::GET, &format!("/users/{id}"), Value::Null)
        .await
        .1;
    assert_eq!(user["name"], "Pat");
    // The dashboard gives a name to show.
    let path = format!("/apps/{}/users/{id}/act-as", app.id);
    let made = h
        .call_admin(
            Method::POST,
            &path,
            Some(json!({ "actor": "ada@agency.example" })),
        )
        .await;
    assert_eq!(made.0, 200, "{made:?}");
    let (_, body) = flow(&h, &app, "token", json!({ "token": made.1["token"] })).await;
    let acting = claims(&body["access_token"]);
    assert_eq!(acting["act"]["sub"], "ada@agency.example");
}

#[tokio::test]
async fn test_users_only_exist_in_development() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let tester = address("t").replace('@', "+multivrs_test@");
    let ask = json!({ "email": tester });
    let guess = json!({ "email": tester, "code": "424242" });
    flow(&h, &app, "code", ask.clone()).await;
    assert!(
        !h.inbox.to(&tester).is_empty(),
        "a real email in production"
    );
    assert_eq!(flow(&h, &app, "code/verify", guess.clone()).await.0, 400);

    let live = h.create_app(default_settings()).await;
    // Every app comes with one for development; this one takes its place.
    sqlx::query(
        "UPDATE apps SET environment = 'production', production_id = NULL WHERE production_id = $1",
    )
    .bind(&live.id)
    .execute(&h.db)
    .await
    .unwrap();
    sqlx::query("UPDATE apps SET environment = 'development', production_id = $2 WHERE id = $1")
        .bind(&app.id)
        .bind(&live.id)
        .execute(&h.db)
        .await
        .unwrap();
    sqlx::query("DELETE FROM verifications WHERE app_id = $1")
        .bind(&app.id)
        .execute(&h.db)
        .await
        .unwrap();
    let mail = h.inbox.to(&tester).len();
    // As often as a test suite likes.
    for _ in 0..8 {
        flow(&h, &app, "code", ask.clone()).await;
        let (status, body) = flow(&h, &app, "code/verify", guess.clone()).await;
        assert_eq!(
            (status, &body["status"]),
            (200, &json!("signed_in")),
            "{body}"
        );
    }
    assert_eq!(h.inbox.to(&tester).len(), mail, "nothing sent");
    // Everyone else still needs their own code.
    let pat = address("pat");
    flow(&h, &app, "code", json!({ "email": pat })).await;
    let guess = json!({ "email": pat, "code": "424242" });
    assert_eq!(flow(&h, &app, "code/verify", guess).await.0, 400);
}

#[tokio::test]
async fn the_log_is_copied_in_order_and_nothing_is_lost() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let (theirs, url) = Theirs::start().await;
    let path = format!("/apps/{}/log-stream", app.id);
    let body = json!({ "url": url, "authorization": "Bearer their-key" });
    let made = h.call_admin(Method::PUT, &path, Some(body)).await.1;
    let secret = made["secret"].as_str().unwrap();
    let tested = h
        .call_admin(Method::POST, &format!("{path}/test"), None)
        .await
        .1;
    assert_eq!(tested["ok"], true, "{tested}");
    assert_eq!(theirs.last(secret)[0]["action"], "test");

    join(&h, &app, &address("pat")).await;
    sqlx::query("UPDATE audit_log SET at = at - interval '10 seconds' WHERE app_id = $1")
        .bind(&app.id)
        .execute(&h.db)
        .await
        .unwrap();
    let wait = async |enough: &dyn Fn() -> bool| {
        for _ in 0..100 {
            if enough() {
                return;
            }
            // It waits longer after a failure than a test should.
            sqlx::query("UPDATE log_streams SET next_attempt_at = now() WHERE app_id = $1 AND next_attempt_at > now() + interval '1 second' AND next_attempt_at < now() + interval '25 seconds'")
                .bind(&app.id)
                .execute(&h.db)
                .await
                .unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        panic!("the log never came");
    };
    theirs.says(503, json!({}));
    let so_far = theirs.count();
    wait(&|| theirs.count() > so_far).await;
    theirs.says(200, json!({}));
    let failed = theirs.count();
    wait(&|| theirs.count() > failed).await;
    let copied = theirs.last(secret);
    let actions: Vec<_> = copied
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["action"].as_str().unwrap())
        .collect();
    assert!(
        actions.contains(&"user.created") && actions.contains(&"session.created"),
        "{actions:?}"
    );
    let ids: Vec<_> = copied
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_i64().unwrap())
        .collect();
    assert!(ids.is_sorted());
    let headers = theirs.asked.lock().unwrap().last().unwrap().0.clone();
    assert_eq!(headers["authorization"], "Bearer their-key");
}

#[tokio::test]
async fn an_app_finds_people_by_its_own_id_for_them() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let people = json!({ "users": [
        { "external_id": "old-1", "email": address("one"), "name": "One" },
        { "external_id": "old-2", "email": address("two") },
    ] });
    let made = server(&h, &app, Method::POST, "/users/import", people)
        .await
        .1;
    let one = format!("/users/{}", made["created"][0]["id"].as_str().unwrap());
    let find = async |id: &str| {
        let path = format!("/users?external_id={id}");
        server(&h, &app, Method::GET, &path, Value::Null).await.1
    };
    assert_eq!(find("old-1").await["data"][0]["name"], "One");
    assert_eq!(
        find("old").await["total"],
        0,
        "the whole id, not part of it"
    );

    let taken = json!({ "external_id": "old-2" });
    let (status, body) = server(&h, &app, Method::PATCH, &one, taken).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (400, &json!("external_id_taken"))
    );
    // Null clears, and what's left out stays.
    let (_, now) = server(&h, &app, Method::PATCH, &one, json!({ "name": null })).await;
    assert_eq!(
        (&now["name"], &now["external_id"]),
        (&Value::Null, &json!("old-1"))
    );
    let (_, now) = server(
        &h,
        &app,
        Method::PATCH,
        &one,
        json!({ "external_id": "new" }),
    )
    .await;
    assert_eq!(now["external_id"], "new");

    let described = server(&h, &app, Method::GET, "/openapi.json", Value::Null)
        .await
        .1;
    assert_eq!(described["openapi"], "3.1.0");
    assert!(described["paths"]["/v1/users/import"]["post"].is_object());
}
