# frozen_string_literal: true

# Run with: bun sdks/conformance/server.ts ruby -Isdks/ruby/lib sdks/ruby/test/multivrs_test.rb
require "minitest/autorun"
require "multivrs"

class MultivrsTest < Minitest::Test
  BACK = "https://app.test/callback"

  def multivrs = @multivrs ||= Multivrs.new

  def refused(code = nil, kind = Multivrs::Error, &)
    error = assert_raises(kind, &)
    assert_equal code, error.code if code
    error
  end

  def test_tokens
    claims = multivrs.auth.verify(ENV.fetch("TEST_TOKEN"))
    assert_equal %w[user_ada sess_1], [claims.user_id, claims.session_id]
    assert claims.allows?(role: "admin", permission: "invoices:write", team: "design")
    refute claims.allows?(permission: "invoices:delete")
    %w[FORGED OTHER_APP OTHER_ISSUER UNSIGNED].each do |name|
      refused("invalid_token", Multivrs::AuthError) { multivrs.auth.verify(ENV.fetch("TEST_TOKEN_#{name}")) }
    end
    ["", nil, "a.b", "a.b.c", "W10.W10.W10"].each do |text|
      refused("invalid_token", Multivrs::AuthError) { multivrs.auth.verify(text) }
    end
    refused("token_expired") { multivrs.auth.verify(ENV.fetch("TEST_TOKEN_EXPIRED")) }
    refute_includes multivrs.inspect + multivrs.auth.inspect + multivrs.data.inspect, "conformance"
  end

  def test_middleware
    app = Multivrs::Middleware.new(->(env) { env["multivrs.user"]&.user_id }, multivrs)
    assert_nil app.call({})
    assert_nil app.call({ "HTTP_AUTHORIZATION" => "Bearer nope" })
    assert_equal "user_ada", app.call({ "HTTP_AUTHORIZATION" => "Bearer #{ENV.fetch("TEST_TOKEN")}" })
  end

  def test_sign_in
    asked = multivrs.auth.sign_in(BACK, provider: "google")
    query = URI.decode_www_form(URI(asked.url).query).to_h
    challenge = Base64.urlsafe_encode64(Digest::SHA256.digest(asked.code_verifier), padding: false)
    assert_equal [asked.state, "google", challenge], query.values_at("state", "provider", "code_challenge")
    tokens = multivrs.auth.exchange_code(challenge, code_verifier: asked.code_verifier, redirect_uri: BACK)
    assert_equal "user_ada", multivrs.auth.verify(tokens.access_token).user_id
    assert_equal "refresh_2", multivrs.auth.refresh("refresh_1").refresh_token
    refused { multivrs.auth.refresh("refresh_0") }
    assert_nil multivrs.auth.sign_out("refresh_2")
    assert_equal "ada@example.com", multivrs.auth.profile("x")["email"]
  end

  def test_users
    users = multivrs.auth.users
    assert_equal "user_ada", users.list(email: "ada@example.com")["data"][0]["id"]
    assert_equal "pro", users.get("user_ada")["public_metadata"]["plan"]
    assert_nil users.update("user_ada", name: nil)["name"]
    assert_equal "act", users.act_as("user_ada", actor: "support@acme.com", session_minutes: 30)["token"]
    assert_equal "in", users.create_sign_in_token("user_ada")["token"]
    assert_equal "sess_1", users.sessions("user_ada")[0]["id"]
    assert_equal "acme", users.organizations("user_ada")[0]["slug"]
    assert_equal([0, 100], users.import([{}] * 150)["created"].map { |one| one["index"] })
    assert_nil users.delete("user_ada")
    assert_equal 404, refused("not_found") { users.get("user_missing") }.status
    assert_equal "user_ada", multivrs.auth.sessions.get("sess_1")["user_id"]
    assert_nil multivrs.auth.sessions.revoke("sess_1")
  end

  def test_organizations
    orgs = multivrs.auth.organizations
    assert_equal "acme", orgs.create(name: "Acme", created_by: "user_ada")["slug"]
    assert_equal 1, orgs.list["total"]
    assert_equal "org_1", orgs.get("acme")["id"]
    assert_equal "Acme 2", orgs.update("acme", name: "Acme 2")["name"]
    assert_nil orgs.add_member("acme", "user_ada", role: "admin")
    assert_nil orgs.set_role("acme", "user_ada", "member")
    assert_equal "user_ada", orgs.members("acme")["data"][0]["user_id"]
    assert_nil orgs.remove_member("acme", "user_ada")
    assert_equal ["bo@acme.com"], orgs.invite("acme", "bo@acme.com")["invited"]
    assert_equal "inv_1", orgs.invitations("acme")[0]["id"]
    assert_nil orgs.revoke_invitation("acme", "inv_1")
    assert_equal "dom_1", orgs.add_domain("acme", "acme.com")["id"]
    assert_equal "acme.com", orgs.verify_domain("acme", "dom_1")["domain"]
    assert_equal "suggest", orgs.update_domain("acme", "dom_1", mode: "suggest")["mode"]
    assert_equal 1, orgs.domains("acme").size
    assert_nil orgs.remove_domain("acme", "dom_1")
    assert_equal "team_1", orgs.create_team("acme", "Design")["id"]
    assert_equal "Art", orgs.rename_team("acme", "team_1", "Art")["name"]
    assert_nil orgs.add_to_team("acme", "team_1", "user_ada")
    assert_nil orgs.remove_from_team("acme", "team_1", "user_ada")
    assert_equal "design", orgs.teams("acme")[0]["slug"]
    assert_nil orgs.delete_team("acme", "team_1")
    assert_nil orgs.delete("acme")
  end

  def test_tables
    orders = multivrs.data.table("orders")
    assert_equal 1, orders.create(note: "a.b,c", paid: true)["id"]
    assert_equal 2, orders.insert([{ note: "two", paid: false }, { note: "three", paid: nil }])
    assert_equal 1, orders.where("note", "eq", "a.b,c").rows[0]["id"]
    assert_equal 1, orders.where("paid", "eq", true).count
    assert_equal "three", orders.where_null("paid").first["note"]
    assert_equal [{ "id" => 3 }, { "id" => 1 }], orders.where_in("id", [1, 3]).order("id", "desc").rows("id")
    assert_equal "two", orders.order("id").offset(1).first["note"]
    assert_equal([1, 2, 3], orders.order("id").map { |row| row["id"] })
    assert_equal 1, orders.upsert({ id: 2, note: "2" }, by: "id")
    assert_equal 1, orders.where("id", "eq", 2).update(note: "changed")
    refused("bad_request", Multivrs::DataError) { orders.delete }
    assert_equal 3, orders.where("id", "gt", 0).delete
    assert_nil orders.first
  end

  def test_more_of_tables
    data = multivrs.data
    reports = data.table("reports")
    lines = data.table("line items").where("price", "gt", 5).order("price", "desc").limit(2)
    found = reports.where_any(["status", "eq", "open"], ["id", "in", [1, 2]], ["paid", "is", nil])
                   .search("red shoe", "title", "text").with("customers").with(lines, as: "lines", by: "report_id")
    assert_equal ["Ada", "Shoe"], [found.first["customers"]["name"], found.first["lines"][0]["title"]]
    assert_equal 2, reports.near("looks", [1, 0.5]).first["id"]
    assert_equal 9.5, reports.totals(by: ["status"], count: true, sum: ["total"])[0]["sum"]["total"]
  end

  def test_documents
    notes = multivrs.data.documents("notes")
    first = notes.create(_id: "a/1", text: "Hello", tags: ["x"], views: 1)
    assert_equal 1, first["_version"]
    changed = notes.update("a/1", set: { text: "Hi" }, increment: { views: 2 }, push: { tags: "y" })
    assert_equal ["Hi", 3, %w[x y]], changed.values_at("text", "views", "tags")
    refused("conflict") { notes.set("a/1", { text: "Mine" }, version: 1) }
    notes.set("b", { text: "Second" })
    notes.set("c", { text: "Third" })
    ids = ->(found) { found.map { |one| one["_id"] } }
    assert_equal %w[a/1], ids[notes.where("tags", "contains", "y").list]
    assert_equal %w[b c], ids[notes.where("_id", "in", %w[b c]).list]
    assert notes.limit(2).page.next
    assert_equal %w[a/1 b c], ids[notes.limit(1)]
    assert_equal "b", notes.search("Second").near("vector", [1, 0.5]).first["_id"]
    multivrs.data.batch([{ do: "create", collection: "logs", data: { text: "x" } },
                         { do: "delete", collection: "notes", id: "c" }])
    assert_nil notes.delete("b")
    refused("not_found") { notes.get("b") }
  end

  def test_functions
    said = multivrs.data.run("messages.send", room: "1")
    assert_equal({ "args" => { "room" => "1" }, "function" => "messages.send", "signedIn" => false }, said)
    assert multivrs.data.as_user("token").run("messages.list")["signedIn"]
    failed = refused("app") { multivrs.data.run("messages.fail") }
    assert_equal ["You already voted", { "votes" => 1 }], [failed.message, failed.data]
  end

  def test_storage
    storage = multivrs.storage
    assert_equal 5, storage.put("notes/a b.txt", "hello", content_type: "text/plain")["size"]
    assert_equal "notes/a b.txt", storage.list(prefix: "notes/")["files"][0]["pathname"]
    assert storage.url("notes/a b.txt", expires_in: 60).end_with?("a b.txt")
    begun = storage.handle_upload({ "pathname" => "../me", "size" => 5 }) { { pathname: "avatars/ada.png" } }
    assert begun["uploadUrl"].end_with?("/avatars/ada.png")
    assert_equal 404, refused { storage.handle_upload({ "ticket" => begun["ticket"] }) }.status
    assert_equal 403, refused { storage.handle_upload({ "ticket" => "#{begun["ticket"]}x" }) }.status
    assert_equal 1, storage.delete("notes/a b.txt", "nothing")
  end

  def test_realtime_and_mail
    pass = multivrs.realtime.create_pass(user: "ada", listen: ["room:1"])
    assert_equal({ "user" => "ada", "listen" => ["room:1"], "send" => [] }, JSON.parse(pass["token"]))
    assert_equal 1, multivrs.realtime.publish("room:1", "hello", { n: 1 })
    sent = multivrs.mail.send(from: "a@example.com", to: "bo@example.com", subject: "Hi", text: "Hi")
    assert_equal "mail_1", sent["id"]
  end

  def test_webhooks
    from = ->(name) { ENV.fetch("TEST_WEBHOOK_#{name}") }
    headers = { "Webhook-Id" => from["ID"], "Webhook-Timestamp" => from["TIMESTAMP"], "Webhook-Signature" => from["SIGNATURE"] }
    event = Multivrs.verify_webhook(headers, from["BODY"], from["SECRET"])
    assert_equal %w[user.created evt_1], event.values_at("type", "id")
    old = headers.merge("Webhook-Timestamp" => from["OLD_TIMESTAMP"], "Webhook-Signature" => from["OLD_SIGNATURE"])
    [[headers, "#{from["BODY"]} "], [old, from["BODY"]], [{}, from["BODY"]]].each do |given, body|
      refused("invalid_webhook") { Multivrs.verify_webhook(given, body, from["SECRET"]) }
    end
  end
end
