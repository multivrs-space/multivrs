"""Run with: bun sdks/conformance/server.ts pytest sdks/python"""

import base64
import hashlib
import json
import os
from urllib.parse import parse_qs, urlparse

import pytest
from multivrs import AuthError, Changes, DataError, Multivrs, MultivrsError, verify_webhook

env = os.environ
multivrs = Multivrs()


def test_tokens():
    claims = multivrs.auth.verify(env["TEST_TOKEN"])
    assert (claims.user_id, claims.session_id) == ("user_ada", "sess_1")
    assert claims.allows(role="admin", permission="invoices:write", team="design")
    assert not claims.allows(permission="invoices:delete")
    for name in ("EXPIRED", "FORGED", "OTHER_APP", "OTHER_ISSUER", "UNSIGNED"):
        with pytest.raises(AuthError):
            multivrs.auth.verify(env[f"TEST_TOKEN_{name}"])
    for text in ("", "a.b", "a.b.c", "W10.W10.W10"):
        with pytest.raises(AuthError):
            multivrs.auth.verify(text)
    with pytest.raises(AuthError) as expired:
        multivrs.auth.verify(env["TEST_TOKEN_EXPIRED"])
    assert expired.value.code == "token_expired"
    assert multivrs.auth.from_header(None) is None
    assert multivrs.auth.from_header("Bearer nope") is None
    assert multivrs.auth.from_header(f"Bearer {env['TEST_TOKEN']}").user_id == "user_ada"


def test_sign_in():
    asked = multivrs.auth.sign_in("https://app.test/callback", provider="google")
    query = parse_qs(urlparse(asked.url).query)
    assert query["state"] == [asked.state] and query["provider"] == ["google"]
    made = hashlib.sha256(asked.code_verifier.encode()).digest()
    challenge = query["code_challenge"][0]
    assert challenge == base64.urlsafe_b64encode(made).rstrip(b"=").decode()
    tokens = multivrs.auth.exchange_code(
        challenge, asked.code_verifier, "https://app.test/callback"
    )
    assert multivrs.auth.verify(tokens.access_token).user_id == "user_ada"
    assert multivrs.auth.refresh("refresh_1").refresh_token == "refresh_2"
    with pytest.raises(AuthError):
        multivrs.auth.refresh("refresh_0")
    multivrs.auth.sign_out("refresh_2")
    assert multivrs.auth.profile("x")["email"] == "ada@example.com"


def test_users():
    users = multivrs.auth.users
    assert users.list(email="ada@example.com")["data"][0]["id"] == "user_ada"
    assert users.get("user_ada")["public_metadata"] == {"plan": "pro"}
    assert users.update("user_ada", name="Ada L")["name"] == "Ada L"
    assert users.act_as("user_ada", actor="support@acme.com", session_minutes=30)["token"] == "act"
    assert users.create_sign_in_token("user_ada")["token"] == "in"
    assert users.sessions("user_ada")[0]["id"] == "sess_1"
    assert users.organizations("user_ada")[0]["slug"] == "acme"
    people = [{"email": f"{n}@example.com"} for n in range(150)]
    assert [one["index"] for one in users.import_(people)["created"]] == [0, 100]
    users.delete("user_ada")
    with pytest.raises(AuthError) as missing:
        users.get("user_missing")
    assert (missing.value.status, missing.value.code) == (404, "not_found")
    multivrs.auth.sessions.revoke("sess_1")


def test_organizations():
    orgs = multivrs.auth.organizations
    assert orgs.create("Acme", created_by="user_ada")["slug"] == "acme"
    assert orgs.list()["total"] == 1 and orgs.get("acme")["id"] == "org_1"
    assert orgs.update("acme", name="Acme 2")["name"] == "Acme 2"
    orgs.add_member("acme", "user_ada", "admin")
    orgs.set_role("acme", "user_ada", "member")
    assert orgs.members("acme")["data"][0]["user_id"] == "user_ada"
    orgs.remove_member("acme", "user_ada")
    assert orgs.invite("acme", ["bo@acme.com"])["invited"] == ["bo@acme.com"]
    assert orgs.invitations("acme")[0]["id"] == "inv_1"
    orgs.revoke_invitation("acme", "inv_1")
    assert orgs.add_domain("acme", "acme.com")["id"] == "dom_1"
    assert orgs.verify_domain("acme", "dom_1")["domain"] == "acme.com"
    assert orgs.update_domain("acme", "dom_1", mode="suggest")["mode"] == "suggest"
    assert len(orgs.domains("acme")) == 1
    orgs.remove_domain("acme", "dom_1")
    assert orgs.create_team("acme", "Design")["id"] == "team_1"
    assert orgs.rename_team("acme", "team_1", "Art")["name"] == "Art"
    orgs.add_to_team("acme", "team_1", "user_ada")
    orgs.remove_from_team("acme", "team_1", "user_ada")
    assert orgs.teams("acme")[0]["slug"] == "design"
    orgs.delete_team("acme", "team_1")
    orgs.delete("acme")


def test_tables():
    orders = multivrs.data.table("orders")
    assert orders.create({"note": "a.b,c", "paid": True})["id"] == 1
    assert orders.insert([{"note": "two", "paid": False}, {"note": "three", "paid": None}]) == 2
    assert orders.where("note", "eq", "a.b,c").rows() == [{"id": 1, "note": "a.b,c", "paid": True}]
    assert orders.where("paid", "eq", True).count() == 1
    assert orders.where_null("paid").first()["note"] == "three"
    assert orders.where_in("id", [1, 3]).order("id", "desc").rows("id") == [{"id": 3}, {"id": 1}]
    assert orders.order("id").limit(1).offset(1).first()["note"] == "two"
    assert orders.upsert({"id": 2, "note": "2"}, by=["id"]) == 1
    assert orders.where("id", "eq", 2).update({"note": "changed"}) == 1
    with pytest.raises(DataError):
        orders.delete()
    assert orders.where("id", "gt", 0).delete() == 3
    assert orders.first() is None


def test_more_of_tables():
    data = multivrs.data
    reports = data.table("reports")
    lines = data.table("line items").where("price", "gt", 5).order("price", "desc").limit(2)
    assert reports.where_any(
        ("status", "eq", "open"), ("id", "in", [1, 2]), ("paid", "is", None)
    ).search("red shoe", ["title", "text"]).include("customers").include(
        lines, called="lines", by="report_id"
    ).rows() == [{"customers": {"name": "Ada"}, "id": 1, "lines": [{"title": "Shoe"}]}]
    assert reports.near("looks", [1, 0.5]).rows() == [{"id": 2}]
    assert reports.totals(by=["status"], count=True, sum=["total"])[0]["sum"] == {"total": 9.5}


def test_documents():
    notes = multivrs.data.documents("notes")
    first = notes.create({"_id": "a/1", "text": "Hello", "tags": ["x"], "views": 1})
    assert first["_version"] == 1
    changed = notes.update(
        "a/1", Changes(set={"text": "Hi"}, increment={"views": 2}, push={"tags": "y"})
    )
    assert (changed["text"], changed["views"], changed["tags"]) == ("Hi", 3, ["x", "y"])
    with pytest.raises(DataError) as stale:
        notes.set("a/1", {"text": "Mine"}, version=1)
    assert stale.value.code == "conflict"
    notes.set("b", {"text": "Second", "tags": []})
    notes.set("c", {"text": "Third", "tags": []})
    assert [one["_id"] for one in notes.where("tags", "contains", "y").list()] == ["a/1"]
    assert [one["_id"] for one in notes.where("_id", "in", ["b", "c"]).list()] == ["b", "c"]
    page = notes.limit(2).page()
    assert len(page.documents) == 2 and page.next
    assert [one["_id"] for one in notes.limit(1)] == ["a/1", "b", "c"]
    assert notes.search("Second").near("vector", [1, 0.5]).first()["_id"] == "b"
    multivrs.data.batch(
        [
            {"do": "create", "collection": "logs", "data": {"text": "x"}},
            {"do": "delete", "collection": "notes", "id": "c"},
        ]
    )
    notes.delete("b")
    with pytest.raises(DataError) as gone:
        notes.get("b")
    assert gone.value.code == "not_found"


def test_functions():
    said = multivrs.data.run("messages.send", room="1", body="Hi")
    assert said == {
        "args": {"room": "1", "body": "Hi"},
        "function": "messages.send",
        "signedIn": False,
    }
    assert multivrs.data.as_user("token").run("messages.list")["signedIn"] is True
    with pytest.raises(DataError) as failed:
        multivrs.data.run("messages.fail")
    assert str(failed.value) == "You already voted" and failed.value.data == {"votes": 1}


def test_storage():
    assert multivrs.storage.put("notes/a b.txt", "hello")["size"] == 5
    assert multivrs.storage.list("notes/")["files"][0]["pathname"] == "notes/a b.txt"
    assert multivrs.storage.url("notes/a b.txt", expires_in=60).endswith("a b.txt")
    asked = {"pathname": "../me", "contentType": "image/png", "size": 5}
    begun = multivrs.storage.handle_upload(asked, lambda upload: {"pathname": "avatars/ada.png"})
    assert begun["uploadUrl"].endswith("/avatars/ada.png")
    with pytest.raises(MultivrsError):  # it was never sent
        multivrs.storage.handle_upload({"ticket": begun["ticket"]}, lambda upload: {})
    with pytest.raises(MultivrsError) as forged:
        multivrs.storage.handle_upload({"ticket": begun["ticket"] + "x"}, lambda upload: {})
    assert forged.value.status == 403
    assert multivrs.storage.delete("notes/a b.txt", "nothing") == 1


def test_realtime_and_mail():
    given = multivrs.realtime.create_pass(user="ada", listen=["room:1"])
    assert json.loads(given["token"]) == {"listen": ["room:1"], "send": [], "user": "ada"}
    assert multivrs.realtime.send("room:1", "hello", {"n": 1}) == 1
    sent = multivrs.mail.send(from_="a@example.com", to="bo@example.com", subject="Hi", text="Hi")
    assert sent["id"] == "mail_1"


def test_webhooks():
    def headers(**more):
        return {
            "Webhook-Id": env["TEST_WEBHOOK_ID"],
            "Webhook-Timestamp": env["TEST_WEBHOOK_TIMESTAMP"],
            "Webhook-Signature": env["TEST_WEBHOOK_SIGNATURE"],
            **more,
        }

    body, secret = env["TEST_WEBHOOK_BODY"], env["TEST_WEBHOOK_SECRET"]
    event = verify_webhook(headers(), body, secret)
    assert (event["type"], event["id"]) == ("user.created", "evt_1")
    old = {
        "Webhook-Timestamp": env["TEST_WEBHOOK_OLD_TIMESTAMP"],
        "Webhook-Signature": env["TEST_WEBHOOK_OLD_SIGNATURE"],
    }
    for given, text in ((headers(), body + " "), (headers(**old), body), ({}, body)):
        with pytest.raises(AuthError):
            verify_webhook(given, text, secret)


def test_fastapi():
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from multivrs.fastapi import MaybeSignedIn, SignedIn, needs

    app = fastapi.FastAPI()

    @app.get("/me")
    def me(user: SignedIn):
        return {"id": user.user_id}

    @app.get("/maybe")
    def maybe(user: MaybeSignedIn):
        return {"in": user is not None}

    @app.get("/refund", dependencies=[needs(permission="refunds:write")])
    def refund():
        return {}

    client, token = TestClient(app), {"authorization": f"Bearer {env['TEST_TOKEN']}"}
    assert client.get("/me").status_code == 401
    assert client.get("/me", headers=token).json() == {"id": "user_ada"}
    assert client.get("/maybe").json() == {"in": False}
    assert client.get("/refund", headers=token).status_code == 403


def test_flask():
    flask = pytest.importorskip("flask")
    from multivrs.flask import signed_in, user

    app = flask.Flask(__name__)

    @app.get("/me")
    @signed_in
    def me():
        return {"id": user.user_id}

    @app.get("/refund")
    @signed_in(permission="refunds:write")
    def refund():
        return {}

    client, token = app.test_client(), {"authorization": f"Bearer {env['TEST_TOKEN']}"}
    assert client.get("/me").status_code == 401
    assert client.get("/me", headers=token).json == {"id": "user_ada"}
    assert client.get("/refund", headers=token).status_code == 403


def test_django():
    django = pytest.importorskip("django")
    from django.conf import settings
    from django.http import JsonResponse
    from django.test import RequestFactory
    from multivrs.django import MultivrsMiddleware, signed_in

    settings.configure()
    django.setup()

    @signed_in
    def me(request):
        return JsonResponse({"id": request.multivrs.user_id})

    app, make = MultivrsMiddleware(me), RequestFactory()
    assert app(make.get("/")).status_code == 401
    signed = make.get("/", headers={"authorization": f"Bearer {env['TEST_TOKEN']}"})
    assert json.loads(app(signed).content) == {"id": "user_ada"}
