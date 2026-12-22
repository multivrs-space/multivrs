//! Webhooks end to end: what's sent, how it's signed, and what happens when
//! nobody answers.

mod support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::State as AxState;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use multivrs_auth::webhooks;
use reqwest::Method;
use serde_json::{Value, json};
use support::{Harness, TestApp, default_settings};

const PASSWORD: &str = "tangerine-orbit-42";

#[derive(Clone)]
struct Receiver {
    url: String,
    got: Arc<Mutex<Vec<(HeaderMap, String)>>>,
    /// What to answer from now on.
    answer: Arc<Mutex<u16>>,
}

impl Receiver {
    async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let receiver = Self {
            url: format!("http://{}/hook", listener.local_addr().unwrap()),
            got: Arc::default(),
            answer: Arc::new(Mutex::new(200)),
        };
        let router = Router::new()
            .route(
                "/hook",
                post(
                    |AxState(me): AxState<Receiver>, headers: HeaderMap, body: String| async move {
                        me.got.lock().unwrap().push((headers, body));
                        StatusCode::from_u16(*me.answer.lock().unwrap()).unwrap()
                    },
                ),
            )
            .with_state(receiver.clone());
        tokio::spawn(async move { axum::serve(listener, router).await });
        receiver
    }

    async fn wait_for(&self, count: usize) -> Vec<(HeaderMap, String)> {
        for _ in 0..200 {
            let got = self.got.lock().unwrap().clone();
            if got.len() >= count {
                return got;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("only {} of {count} arrived", self.got.lock().unwrap().len());
    }

    async fn events(&self, count: usize) -> Vec<Value> {
        let got = self.wait_for(count).await;
        got.iter()
            .map(|(_, body)| serde_json::from_str(body).unwrap())
            .collect()
    }
}

async fn add(h: &Harness, app: &TestApp, body: Value) -> (u16, Value) {
    h.call_admin(
        Method::POST,
        &format!("/apps/{}/webhooks", app.id),
        Some(body),
    )
    .await
}

fn email() -> String {
    format!("{}@example.com", uuid::Uuid::new_v4().simple())
}

fn has(events: &[Value], kind: &str) -> bool {
    events.iter().any(|event| event["type"] == kind)
}

#[tokio::test]
async fn an_app_hears_about_its_people_signed_and_in_full() {
    let h = Harness::start().await;
    let (app, other) = (
        h.create_app(default_settings()).await,
        h.create_app(default_settings()).await,
    );
    let (mine, theirs, ends_only) = (
        Receiver::start().await,
        Receiver::start().await,
        Receiver::start().await,
    );
    let (status, made) = add(&h, &app, json!({ "url": mine.url })).await;
    assert_eq!(status, 201);
    let secret = made["secret"].as_str().unwrap();
    add(&h, &other, json!({ "url": theirs.url })).await;
    add(
        &h,
        &app,
        json!({ "url": ends_only.url, "events": ["session.ended"] }),
    )
    .await;

    let address = email();
    let browser = h.browser(&app);
    browser.register(&h.inbox, &address, PASSWORD).await;
    // Created, updated (verified), then signed in.
    let events = mine.events(3).await;
    assert!(
        has(&events, "user.created") && has(&events, "user.updated"),
        "{events:#?}"
    );
    assert!(has(&events, "session.created"));
    let created = events.iter().find(|e| e["type"] == "user.created").unwrap();
    assert_eq!(created["data"]["email"], address);
    assert_eq!(created["data"]["name"], "Pat");
    assert!(!created.to_string().contains("argon2"));

    for (headers, body) in mine.wait_for(3).await {
        let header = |name: &str| headers[name].to_str().unwrap().to_string();
        let at = header("webhook-timestamp").parse().unwrap();
        let expected = webhooks::sign(secret, &header("webhook-id"), at, &body).unwrap();
        assert_eq!(header("webhook-signature"), expected);
    }

    let user = created["data"]["id"].as_str().unwrap();
    // Looking around is no news.
    browser.get("/account").await;
    let path = format!("/apps/{}/users/{user}/sign-out", app.id);
    assert_eq!(h.call_admin(Method::POST, &path, None).await.0, 200);
    let ended = ends_only.events(1).await;
    assert_eq!(ended[0]["type"], "session.ended");
    assert_eq!(ended[0]["data"]["user_id"], user);
    let path = format!("/apps/{}/users/{user}", app.id);
    assert_eq!(h.call_admin(Method::DELETE, &path, None).await.0, 204);
    let events = mine.events(5).await;
    assert_eq!(events.len(), 5, "{events:?}");
    let gone = events.iter().find(|e| e["type"] == "user.deleted").unwrap();
    assert_eq!(gone["data"]["id"], user);
    assert_eq!(theirs.got.lock().unwrap().len(), 0);
    assert_eq!(ends_only.got.lock().unwrap().len(), 1);

    // Deleting the whole app with webhooks and people in it still works.
    browser.register(&h.inbox, &email(), PASSWORD).await;
    let path = format!("/apps/{}", app.id);
    assert_eq!(h.call_admin(Method::DELETE, &path, None).await.0, 204);
}

#[tokio::test]
async fn a_failure_is_tried_again_and_a_goodbye_is_respected() {
    let h = Harness::start().await;
    let app = h.create_app(default_settings()).await;
    let receiver = Receiver::start().await;
    *receiver.answer.lock().unwrap() = 500;
    let (_, made) = add(&h, &app, json!({ "url": receiver.url })).await;
    let base = format!("/apps/{}/webhooks/{}", app.id, made["id"].as_str().unwrap());
    let (status, _) = h
        .call_admin(Method::POST, &format!("{base}/test"), None)
        .await;
    assert_eq!(status, 201);
    receiver.wait_for(1).await;
    *receiver.answer.lock().unwrap() = 204;
    // The second try, five seconds later, is the same event.
    let got = receiver.wait_for(2).await;
    assert_eq!(got[0].0["webhook-id"], got[1].0["webhook-id"]);
    let list = format!("{base}/deliveries");
    let mut delivery = Value::Null;
    for _ in 0..40 {
        delivery = h.call_admin(Method::GET, &list, None).await.1["data"][0].clone();
        if !delivery["delivered_at"].is_null() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(delivery["attempts"], 2);
    assert_eq!(delivery["last_status"], 204);
    assert!(delivery["next_attempt_at"].is_null());

    let again = format!("{list}/{}/resend", delivery["id"].as_str().unwrap());
    *receiver.answer.lock().unwrap() = 410;
    assert_eq!(h.call_admin(Method::POST, &again, None).await.0, 202);
    receiver.wait_for(3).await;
    let list = format!("/apps/{}/webhooks", app.id);
    let mut on = true;
    for _ in 0..40 {
        on = h.call_admin(Method::GET, &list, None).await.1["data"][0]["enabled"] == true;
        if !on {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!on, "410 turns it off");
    assert_eq!(
        h.call_admin(Method::POST, &format!("{base}/test"), None)
            .await
            .0,
        400
    );
}

#[tokio::test]
async fn webhooks_belong_to_one_app_and_are_checked() {
    let h = Harness::start().await;
    let (app, other) = (
        h.create_app(default_settings()).await,
        h.create_app(default_settings()).await,
    );
    let bad = add(&h, &app, json!({ "url": "nope" })).await;
    assert_eq!(bad.1["error"]["code"], "invalid_url");
    let bad = add(
        &h,
        &app,
        json!({ "url": "https://example.com", "events": ["user.sneezed"] }),
    )
    .await;
    assert_eq!(bad.1["error"]["code"], "unknown_event");
    let (_, made) = add(&h, &app, json!({ "url": "https://example.com/x" })).await;
    let id = made["id"].as_str().unwrap();
    for (method, end) in [
        (Method::GET, "/secret"),
        (Method::POST, "/secret"),
        (Method::DELETE, ""),
    ] {
        let path = format!("/apps/{}/webhooks/{id}{end}", other.id);
        assert_eq!(h.call_admin(method, &path, None).await.0, 404);
    }
    let path = format!("/apps/{}/webhooks/{id}/secret", app.id);
    assert_eq!(
        h.call_admin(Method::GET, &path, None).await.1["secret"],
        made["secret"]
    );
    let fresh = h.call_admin(Method::POST, &path, None).await.1;
    assert_ne!(fresh["secret"], made["secret"]);
    for _ in 0..9 {
        assert_eq!(
            add(&h, &app, json!({ "url": "https://example.com/x" }))
                .await
                .0,
            201
        );
    }
    let full = add(&h, &app, json!({ "url": "https://example.com/x" })).await;
    assert_eq!(full.1["error"]["code"], "too_many_webhooks");
}
