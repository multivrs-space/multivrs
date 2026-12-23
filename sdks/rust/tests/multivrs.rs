//! Run with:
//! bun sdks/conformance/server.ts cargo test --manifest-path sdks/rust/Cargo.toml --features axum
use std::env::var;

use multivrs::*;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

fn env(name: &str) -> String {
    var(format!("TEST_{name}")).expect("run this with sdks/conformance/server.ts")
}

fn refused<T>(done: Result<T>, code: &str) -> Error {
    match done {
        Ok(_) => panic!("it should have been refused: {code}"),
        Err(error) => {
            assert!(
                code.is_empty() || error.code == code,
                "{error:?} isn't {code}"
            );
            error
        }
    }
}

#[tokio::test]
async fn tokens() -> Result<()> {
    let multivrs = Multivrs::new();
    let auth = multivrs.auth()?;
    let claims = auth.verify(&env("TOKEN")).await?;
    assert_eq!(
        (&*claims.user_id, &*claims.session_id),
        ("user_ada", "sess_1")
    );
    assert!(claims.allows(Needs {
        role: Some("admin"),
        permission: Some("invoices:write"),
        team: Some("design")
    }));
    assert!(!claims.allows(Needs {
        permission: Some("invoices:delete"),
        ..Default::default()
    }));
    for name in ["FORGED", "OTHER_APP", "OTHER_ISSUER", "UNSIGNED"] {
        refused(
            auth.verify(&env(&format!("TOKEN_{name}"))).await,
            "invalid_token",
        );
    }
    for text in ["", "a.b", "a.b.c", "W10.W10.W10", "a.b.c.d"] {
        refused(auth.verify(text).await, "invalid_token");
    }
    refused(auth.verify(&env("TOKEN_EXPIRED")).await, "token_expired");
    Ok(())
}

#[tokio::test]
async fn sign_in() -> Result<()> {
    use base64::Engine;
    const BACK: &str = "https://app.test/callback";
    let multivrs = Multivrs::new();
    let auth = multivrs.auth()?;
    let asked = auth.sign_in(
        BACK,
        SignInOptions {
            provider: Some("google"),
            ..Default::default()
        },
    );
    let made = Sha256::digest(&asked.code_verifier);
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(made);
    assert!(
        asked.url.contains(&format!("code_challenge={challenge}"))
            && asked.url.contains("provider=google")
    );
    let tokens = auth
        .exchange_code(&challenge, &asked.code_verifier, BACK)
        .await?;
    auth.verify(&tokens.access_token).await?;
    assert_eq!(
        auth.refresh("refresh_1").await?.refresh_token.as_deref(),
        Some("refresh_2")
    );
    refused(auth.refresh("refresh_0").await, "");
    auth.sign_out("refresh_2").await?;
    assert_eq!(auth.profile("x").await?["email"], "ada@example.com");
    Ok(())
}

#[tokio::test]
async fn users() -> Result<()> {
    let multivrs = Multivrs::new();
    let auth = multivrs.auth()?;
    let users = auth.users();
    let filter = UserFilter {
        email: Some("ada@example.com"),
        ..Default::default()
    };
    assert_eq!(users.list(filter).await?.data[0].id, "user_ada");
    assert_eq!(users.get("user_ada").await?.public_metadata["plan"], "pro");
    assert_eq!(
        users
            .update("user_ada", json!({ "name": "Ada L" }))
            .await?
            .name
            .as_deref(),
        Some("Ada L")
    );
    let options = ActAs {
        actor: "support@acme.com",
        session_minutes: Some(30),
        return_to: None,
    };
    assert_eq!(users.act_as("user_ada", options).await?.token, "act");
    assert_eq!(
        users
            .create_sign_in_token("user_ada", None, None)
            .await?
            .token,
        "in"
    );
    assert_eq!(users.sessions("user_ada").await?[0].id, "sess_1");
    assert_eq!(users.organizations("user_ada").await?[0]["slug"], "acme");
    assert_eq!(
        users.import(&vec![json!({}); 150]).await?.created[1].index,
        100
    );
    users.delete("user_ada").await?;
    assert_eq!(
        refused(users.get("user_missing").await, "not_found").status,
        404
    );
    assert_eq!(
        auth.session("sess_1").await?.user_id.as_deref(),
        Some("user_ada")
    );
    auth.revoke_session("sess_1").await
}

#[tokio::test]
async fn organizations() -> Result<()> {
    let multivrs = Multivrs::new();
    let orgs = multivrs.auth()?.organizations();
    assert_eq!(orgs.create("Acme", Map::new()).await?["slug"], "acme");
    assert_eq!(orgs.list(Page::default()).await?.total, 1);
    assert_eq!(orgs.get("acme").await?["id"], "org_1");
    assert_eq!(
        orgs.update("acme", json!({ "name": "Acme 2" })).await?["name"],
        "Acme 2"
    );
    orgs.add_member("acme", "user_ada", Some("admin")).await?;
    orgs.set_role("acme", "user_ada", "member").await?;
    assert_eq!(
        orgs.members("acme", Page::default()).await?.data[0]["user_id"],
        "user_ada"
    );
    orgs.remove_member("acme", "user_ada").await?;
    assert_eq!(
        orgs.invite("acme", &["bo@acme.com"], None).await?["invited"][0],
        "bo@acme.com"
    );
    assert_eq!(orgs.invitations("acme").await?[0]["id"], "inv_1");
    orgs.revoke_invitation("acme", "inv_1").await?;
    assert_eq!(
        orgs.add_domain("acme", json!({ "domain": "acme.com" }))
            .await?["id"],
        "dom_1"
    );
    assert_eq!(
        orgs.verify_domain("acme", "dom_1").await?["domain"],
        "acme.com"
    );
    assert_eq!(
        orgs.update_domain("acme", "dom_1", json!({ "mode": "suggest" }))
            .await?["mode"],
        "suggest"
    );
    assert_eq!(orgs.domains("acme").await?.len(), 1);
    orgs.remove_domain("acme", "dom_1").await?;
    assert_eq!(
        orgs.create_team("acme", "Design", None).await?["id"],
        "team_1"
    );
    assert_eq!(
        orgs.rename_team("acme", "team_1", "Art").await?["name"],
        "Art"
    );
    orgs.add_to_team("acme", "team_1", "user_ada").await?;
    orgs.remove_from_team("acme", "team_1", "user_ada").await?;
    assert_eq!(orgs.teams("acme").await?[0]["slug"], "design");
    orgs.delete_team("acme", "team_1").await?;
    orgs.delete("acme").await
}

#[tokio::test]
async fn more_of_tables() -> Result<()> {
    let data = Multivrs::new().data()?;
    let reports = data.table("reports");
    let lines = data
        .table("line items")
        .filter("price", "gt", 5)
        .order("price", Order::Desc)
        .limit(2);
    let found: Vec<Value> = reports
        .filter_any([
            Test::is("status", "eq", "open"),
            Test::is_in("id", [1, 2]),
            Test::is_null("paid"),
        ])
        .search("red shoe", &["title", "text"])
        .with(&data.table("customers"), Joining::default())
        .with(
            &lines,
            Joining {
                called: Some("lines"),
                by: Some("report_id"),
                ..Joining::default()
            },
        )
        .rows()
        .await?;
    assert_eq!(found[0]["customers"]["name"], "Ada");
    assert_eq!(found[0]["lines"][0]["title"], "Shoe");
    let near: Option<Value> = reports.near("looks", &[1.0, 0.5]).first().await?;
    assert_eq!(near.unwrap()["id"], 2);
    let totals: Vec<Value> = reports
        .totals(Totals {
            by: &["status"],
            count: true,
            sum: &["total"],
            ..Totals::default()
        })
        .await?;
    assert_eq!(totals[0]["sum"]["total"], 9.5);
    Ok(())
}

#[tokio::test]
async fn tables() -> Result<()> {
    #[derive(Deserialize, Serialize)]
    struct Row {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<i64>,
        note: String,
        paid: Option<bool>,
    }
    let row = |note: &str, paid| Row {
        id: None,
        note: note.into(),
        paid,
    };
    let orders = Multivrs::new().data()?.table("orders");
    assert_eq!(
        orders.create::<Row>(row("a.b,c", Some(true))).await?.id,
        Some(1)
    );
    assert_eq!(
        orders
            .insert([row("two", Some(false)), row("three", None)])
            .await?,
        2
    );
    assert_eq!(
        orders.filter("note", "eq", "a.b,c").rows::<Row>().await?[0].id,
        Some(1)
    );
    assert_eq!(orders.filter("paid", "eq", true).count().await?, 1);
    assert_eq!(
        orders
            .filter_null("paid")
            .first::<Row>()
            .await?
            .unwrap()
            .note,
        "three"
    );
    let some: Vec<Value> = orders
        .filter_in("id", [1, 3])
        .order("id", Order::Desc)
        .select(&["id"])
        .rows()
        .await?;
    assert_eq!(some, [json!({ "id": 3 }), json!({ "id": 1 })]);
    assert_eq!(
        orders
            .order("id", Order::Asc)
            .offset(1)
            .first::<Row>()
            .await?
            .unwrap()
            .note,
        "two"
    );
    assert_eq!(
        orders
            .upsert(json!({ "id": 2, "note": "2" }), &["id"])
            .await?,
        1
    );
    assert_eq!(
        orders
            .filter("id", "eq", 2)
            .update(json!({ "note": "changed" }))
            .await?,
        1
    );
    refused(orders.delete().await, "bad_request");
    assert_eq!(orders.filter("id", "gt", 0).delete().await?, 3);
    assert!(orders.first::<Row>().await?.is_none());
    Ok(())
}

#[tokio::test]
async fn documents() -> Result<()> {
    #[derive(Debug, Default, Deserialize, Serialize)]
    #[serde(default)]
    struct Note {
        text: String,
        tags: Vec<String>,
        views: i64,
    }
    let note = |text: &str| Note {
        text: text.into(),
        ..Default::default()
    };
    let data = Multivrs::new().data()?;
    let notes = data.documents::<Note>("notes");
    let first = notes
        .create(json!({ "_id": "a/1", "text": "Hello", "tags": ["x"], "views": 1 }))
        .await?;
    assert_eq!((first.version, &*first.body.text), (1, "Hello"));
    let changes = Changes::new()
        .set("text", "Hi")
        .increment("views", 2)
        .push("tags", "y");
    let changed = notes.update("a/1", changes, None).await?;
    assert_eq!(
        (
            &*changed.body.text,
            changed.body.views,
            changed.body.tags.len()
        ),
        ("Hi", 3, 2)
    );
    assert!(refused(notes.set("a/1", note("Mine"), Some(1)).await, "conflict").is_conflict());
    notes.set("b", note("Second"), None).await?;
    notes.set("c", note("Third"), None).await?;
    assert_eq!(
        notes.filter("tags", "contains", "y").list().await?[0].id,
        "a/1"
    );
    assert_eq!(notes.filter("_id", "in", ["b", "c"]).list().await?.len(), 2);
    assert!(notes.limit(2).page().await?.next.is_some());
    let mut all = vec![];
    notes.limit(1).each(|one| all.push(one.id)).await?;
    assert_eq!(all, ["a/1", "b", "c"]);
    assert_eq!(
        notes
            .search("Second")
            .near("vector", &[1.0, 0.5])
            .first()
            .await?
            .unwrap()
            .id,
        "b"
    );
    data.batch(vec![
        json!({ "do": "create", "collection": "logs", "data": { "text": "x" } }),
        json!({ "do": "delete", "collection": "notes", "id": "c" }),
    ])
    .await?;
    notes.delete("b", None).await?;
    assert!(refused(notes.get("b").await, "not_found").is_not_found());
    Ok(())
}

#[tokio::test]
async fn functions() -> Result<()> {
    let data = Multivrs::new().data()?;
    let said: Value = data.run("messages.send", json!({ "room": "1" })).await?;
    assert_eq!(
        said,
        json!({ "args": { "room": "1" }, "function": "messages.send", "signedIn": false })
    );
    assert_eq!(
        data.as_user("token")
            .run::<Value>("messages.list", ())
            .await?["signedIn"],
        true
    );
    let failed = refused(data.run::<Value>("messages.fail", ()).await, "app");
    assert_eq!(
        (&*failed.message, failed.data),
        ("You already voted", Some(json!({ "votes": 1 })))
    );
    Ok(())
}

#[tokio::test]
async fn storage() -> Result<()> {
    let storage = Multivrs::new().storage()?;
    assert_eq!(
        storage
            .put("notes/a b.txt", "hello", PutOptions::default())
            .await?
            .size,
        5
    );
    assert_eq!(
        storage.list("notes/", None).await?.files[0].pathname,
        "notes/a b.txt"
    );
    assert!(
        storage
            .url("notes/a b.txt", Some(60))
            .await?
            .ends_with("a b.txt")
    );
    let allow = async |asked: UploadRequest| {
        if asked.size > 10 {
            return Err(Error::refuse("Too big"));
        }
        Ok(AllowedUpload {
            pathname: "avatars/ada.png".into(),
            ..Default::default()
        })
    };
    let begun = storage
        .handle_upload(&json!({ "pathname": "../me", "size": 5 }), allow)
        .await?;
    assert!(
        begun["uploadUrl"]
            .as_str()
            .unwrap()
            .ends_with("/avatars/ada.png")
    );
    refused(
        storage.handle_upload(&json!({ "size": 50 }), allow).await,
        "forbidden",
    );
    let ticket = begun["ticket"].as_str().unwrap();
    assert_eq!(
        refused(
            storage
                .handle_upload(&json!({ "ticket": ticket }), allow)
                .await,
            ""
        )
        .status,
        404
    );
    refused(
        storage
            .handle_upload(&json!({ "ticket": format!("x{ticket}") }), allow)
            .await,
        "forbidden",
    );
    assert_eq!(storage.delete(&["notes/a b.txt", "nothing"]).await?, 1);
    Ok(())
}

#[tokio::test]
async fn realtime_and_mail() -> Result<()> {
    let multivrs = Multivrs::new();
    let options = PassOptions {
        user: Some("ada"),
        listen: &["room:1"],
        ..Default::default()
    };
    let pass = multivrs.realtime()?.create_pass(options).await?;
    assert_eq!(
        pass.token,
        r#"{"user":"ada","listen":["room:1"],"send":[]}"#
    );
    assert_eq!(
        multivrs
            .realtime()?
            .send("room:1", "hello", json!({ "n": 1 }))
            .await?,
        1
    );
    let email = Email {
        from: "a@example.com".into(),
        to: vec!["bo@example.com".into()],
        subject: "Hi".into(),
        text: Some("Hi".into()),
        ..Default::default()
    };
    assert_eq!(multivrs.mail()?.send(&email).await?.id, "mail_1");
    Ok(())
}

#[test]
fn webhooks() -> Result<()> {
    let of = |name: &str| env(&format!("WEBHOOK_{name}"));
    let (id, body, secret) = (of("ID"), of("BODY"), of("SECRET"));
    let check = |at: &str, signature: &str, body: &str| {
        let header = |name: &str| match name {
            "webhook-id" => Some(&*id),
            "webhook-timestamp" => Some(at),
            _ => Some(signature),
        };
        verify_webhook(header, body.as_bytes(), &secret)
    };
    let event = check(&of("TIMESTAMP"), &of("SIGNATURE"), &body)?;
    assert_eq!((&*event.kind, &*event.id), ("user.created", "evt_1"));
    refused(
        check(&of("TIMESTAMP"), &of("SIGNATURE"), &format!("{body} ")),
        "invalid_webhook",
    );
    refused(
        check(&of("OLD_TIMESTAMP"), &of("OLD_SIGNATURE"), &body),
        "invalid_webhook",
    );
    refused(
        verify_webhook(|_| None, body.as_bytes(), &secret),
        "invalid_webhook",
    );
    Ok(())
}

#[cfg(feature = "axum")]
#[tokio::test]
async fn with_axum() {
    use ::axum::body::Body;
    use ::axum::http::Request;
    use ::axum::{Router, routing::get};
    use multivrs::axum::SignedIn;
    use tower::ServiceExt;
    let app = Router::new()
        .route("/", get(async |SignedIn(person): SignedIn| person.user_id))
        .with_state(Multivrs::new());
    for (token, status) in [("nope".to_owned(), 401), (env("TOKEN"), 200)] {
        let request = Request::get("/").header("authorization", format!("Bearer {token}"));
        let answer = app
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(answer.status(), status);
    }
}
