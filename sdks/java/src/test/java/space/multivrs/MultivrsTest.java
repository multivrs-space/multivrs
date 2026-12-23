package space.multivrs;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

/** Run with: sdks/test.sh java */
class MultivrsTest {
  static final String BACK = "https://app.test/callback";
  final Multivrs multivrs = new Multivrs();

  record Row(Long id, String note, Boolean paid) {}

  record Note(String text, List<String> tags, int views) {}

  static String env(String name) {
    return assertNotNull2(System.getenv("TEST_" + name));
  }

  static String assertNotNull2(String value) {
    assertNotNull(value, "run this with sdks/test.sh");
    return value;
  }

  static MultivrsException refused(String code, Executable run) {
    var error = assertThrows(MultivrsException.class, run);
    if (!code.isEmpty()) {
      assertEquals(code, error.code());
    }
    return error;
  }

  @Test
  void tokens() {
    var auth = multivrs.auth();
    var claims = auth.verify(env("TOKEN"));
    assertEquals("user_ada sess_1", claims.userId() + " " + claims.sessionId());
    assertTrue(claims.hasRole("admin") && claims.hasPermission("invoices:write") && claims.inTeam("design"));
    assertFalse(claims.hasPermission("invoices:delete"));
    for (var name : List.of("FORGED", "OTHER_APP", "OTHER_ISSUER", "UNSIGNED")) {
      refused("invalid_token", () -> auth.verify(env("TOKEN_" + name)));
    }
    for (var text : List.of("", "a.b", "a.b.c", "W10.W10.W10", "....")) {
      refused("invalid_token", () -> auth.verify(text));
    }
    refused("token_expired", () -> auth.verify(env("TOKEN_EXPIRED")));
    assertTrue(auth.fromHeader(null).isEmpty() && auth.fromHeader("Bearer nope").isEmpty());
    assertEquals("user_ada", auth.fromHeader("bearer " + env("TOKEN")).orElseThrow().userId());
  }

  @Test
  void signIn() throws Exception {
    var auth = multivrs.auth();
    var asked = auth.signIn(BACK, SignIn.Options.USUAL.withProvider("google"));
    var made = MessageDigest.getInstance("SHA-256").digest(asked.codeVerifier().getBytes(StandardCharsets.US_ASCII));
    var challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(made);
    assertTrue(asked.url().contains("code_challenge=" + challenge) && asked.url().contains("provider=google"));
    var tokens = auth.exchangeCode(challenge, asked.codeVerifier(), BACK);
    assertEquals("user_ada", auth.verify(tokens.accessToken()).userId());
    assertEquals("refresh_2", auth.refresh("refresh_1").refreshToken());
    refused("", () -> auth.refresh("refresh_0"));
    auth.signOut("refresh_2");
    assertEquals("ada@example.com", auth.profile("x").get("email").asText());
  }

  @Test
  void users() {
    var users = multivrs.auth().users();
    assertEquals("user_ada", users.findByEmail("ada@example.com").data().get(0).id());
    assertEquals("pro", users.get("user_ada").publicMetadata().get("plan").asText());
    assertEquals("Ada L", users.update("user_ada", Map.of("name", "Ada L")).name());
    assertEquals("act", users.actAs("user_ada", "support@acme.com", 30, null).token());
    assertEquals("in", users.createSignInToken("user_ada", null, null).token());
    assertEquals("sess_1", users.sessions("user_ada").get(0).get("id").asText());
    assertEquals("acme", users.organizations("user_ada").get(0).get("slug").asText());
    var people = Collections.nCopies(150, Map.of("email", "a@example.com"));
    assertEquals(100, users.importAll(people).created().get(1).index());
    users.delete("user_ada");
    assertEquals(404, refused("not_found", () -> users.get("user_missing")).status());
    assertEquals("user_ada", multivrs.auth().session("sess_1").get("user_id").asText());
    multivrs.auth().revokeSession("sess_1");
  }

  @Test
  void organizations() {
    var orgs = multivrs.auth().organizations();
    assertEquals("acme", orgs.create("Acme", Map.of("created_by", "user_ada")).get("slug").asText());
    assertEquals(1, orgs.list(20, 0).total());
    assertEquals("org_1", orgs.get("acme").get("id").asText());
    assertEquals("Acme 2", orgs.update("acme", Map.of("name", "Acme 2")).get("name").asText());
    orgs.addMember("acme", "user_ada", "admin");
    orgs.setRole("acme", "user_ada", "member");
    assertEquals("user_ada", orgs.members("acme", 20, 0).data().get(0).get("user_id").asText());
    orgs.removeMember("acme", "user_ada");
    assertEquals("bo@acme.com", orgs.invite("acme", List.of("bo@acme.com"), null).get("invited").get(0).asText());
    assertEquals("inv_1", orgs.invitations("acme").get(0).get("id").asText());
    orgs.revokeInvitation("acme", "inv_1");
    assertEquals("dom_1", orgs.addDomain("acme", "acme.com", null, null).get("id").asText());
    assertEquals("acme.com", orgs.verifyDomain("acme", "dom_1").get("domain").asText());
    assertEquals("suggest", orgs.updateDomain("acme", "dom_1", Map.of("mode", "suggest")).get("mode").asText());
    assertEquals(1, orgs.domains("acme").size());
    orgs.removeDomain("acme", "dom_1");
    assertEquals("team_1", orgs.createTeam("acme", "Design", null).get("id").asText());
    assertEquals("Art", orgs.renameTeam("acme", "team_1", "Art").get("name").asText());
    orgs.addToTeam("acme", "team_1", "user_ada");
    orgs.removeFromTeam("acme", "team_1", "user_ada");
    assertEquals("design", orgs.teams("acme").get(0).get("slug").asText());
    orgs.deleteTeam("acme", "team_1");
    orgs.delete("acme");
  }

  @Test
  void tables() {
    var orders = multivrs.data().table("orders");
    assertEquals(1, orders.create(Map.of("note", "a.b,c", "paid", true), Row.class).id());
    assertEquals(2, orders.insert(List.of(Map.of("note", "two", "paid", false), Collections.singletonMap("note", "three"))));
    assertEquals(1, orders.where("note", "eq", "a.b,c").rows(Row.class).get(0).id());
    assertEquals(1, orders.where("paid", "eq", true).count());
    assertEquals("three", orders.whereNull("paid").first(Row.class).orElseThrow().note());
    var some = orders.whereIn("id", List.of(1, 3)).order("id", Order.DESC).select("id").rows(Row.class);
    assertEquals(List.of(new Row(3L, null, null), new Row(1L, null, null)), some);
    assertEquals("two", orders.order("id", Order.ASC).offset(1).first(Row.class).orElseThrow().note());
    assertEquals(1, orders.upsert(Map.of("id", 2, "note", "2"), "id"));
    assertEquals(1, orders.where("id", "eq", 2).update(Map.of("note", "changed")));
    refused("bad_request", orders::delete);
    assertEquals(3, orders.where("id", "gt", 0).delete());
    assertTrue(orders.first(Row.class).isEmpty());
  }

  @Test
  void moreOfTables() {
    var data = multivrs.data();
    var reports = data.table("reports");
    var lines = data.table("line items").where("price", "gt", 5).order("price", Order.DESC).limit(2);
    var found =
        reports
            .whereAny(Table.Test.is("status", "eq", "open"), Table.Test.in("id", List.of(1, 2)), Table.Test.isNull("paid"))
            .search("red shoe", "title", "text")
            .with("customers")
            .with(lines, Table.Joining.as("lines").withBy("report_id"))
            .first(Map.class)
            .orElseThrow();
    assertEquals(Map.of("name", "Ada"), found.get("customers"));
    assertEquals(List.of(Map.of("title", "Shoe")), found.get("lines"));
    assertEquals(2, reports.near("looks", 1, 0.5f).first(Map.class).orElseThrow().get("id"));
    var totals = reports.totals(Table.Totals.count().andBy("status").andSum("total"), Map.class);
    assertEquals(Map.of("total", 9.5), totals.get(0).get("sum"));
  }

  @Test
  void documents() {
    var notes = multivrs.data().documents("notes", Note.class);
    var first = notes.create(Map.of("_id", "a/1", "text", "Hello", "tags", List.of("x"), "views", 1));
    assertEquals(1, first.version());
    var changed = notes.update("a/1", Changes.set("text", "Hi").andIncrement("views", 2).andPush("tags", "y"));
    assertEquals(new Note("Hi", List.of("x", "y"), 3), changed.body());
    var mine = new Note("Mine", List.of(), 0);
    refused("conflict", () -> notes.set("a/1", mine, 1));
    notes.set("b", new Note("Second", List.of(), 0));
    notes.set("c", new Note("Third", List.of(), 0));
    assertEquals("a/1", notes.where("tags", "contains", "y").list().get(0).id());
    assertEquals(2, notes.where("_id", "in", List.of("b", "c")).list().size());
    assertNotNull(notes.limit(2).page().next());
    var all = new ArrayList<String>();
    notes.limit(1).forEach(one -> all.add(one.id()));
    assertEquals(List.of("a/1", "b", "c"), all);
    assertEquals("b", notes.search("Second").near("vector", new float[] {1, 0.5f}).first().orElseThrow().id());
    multivrs.data().batch(
        List.of(
            Map.of("do", "create", "collection", "logs", "data", Map.of("text", "x")),
            Map.of("do", "delete", "collection", "notes", "id", "c")));
    notes.delete("b");
    refused("not_found", () -> notes.get("b"));
  }

  @Test
  void functions() {
    var data = multivrs.data();
    var said = data.run("messages.send", Map.of("room", "1"), JsonNode.class);
    assertEquals("1 messages.send false", said.at("/args/room").asText() + " " + said.get("function").asText() + " " + said.get("signedIn"));
    assertTrue(data.asUser("token").run("messages.list", null, JsonNode.class).get("signedIn").asBoolean());
    var failed = refused("app", () -> data.run("messages.fail", null, JsonNode.class));
    assertEquals("You already voted 1", failed.getMessage() + " " + failed.data().get("votes"));
  }

  @Test
  void storage() {
    var storage = multivrs.storage();
    assertEquals(5, storage.put("notes/a b.txt", "hello".getBytes(StandardCharsets.UTF_8), "text/plain").size());
    assertEquals("notes/a b.txt", storage.list("notes/").files().get(0).pathname());
    assertTrue(storage.url("notes/a b.txt", 60).endsWith("a b.txt"));
    var ask = Link.JSON.createObjectNode().put("pathname", "../me").put("size", 5);
    var begun = storage.handleUpload(ask, asked -> new Storage.AllowedUpload("avatars/ada.png"));
    assertTrue(begun.get("uploadUrl").asText().endsWith("/avatars/ada.png"));
    refused("forbidden", () -> storage.handleUpload(ask, asked -> { throw MultivrsException.refuse("Too big"); }));
    var ticket = Link.JSON.createObjectNode().set("ticket", begun.get("ticket"));
    assertEquals(404, refused("", () -> storage.handleUpload(ticket, asked -> null)).status());
    var forged = Link.JSON.createObjectNode().put("ticket", "x" + begun.get("ticket").asText());
    refused("forbidden", () -> storage.handleUpload(forged, asked -> null));
    assertEquals(1, storage.delete("notes/a b.txt", "nothing"));
  }

  @Test
  void realtimeAndMail() {
    var pass = multivrs.realtime().createPass(new Realtime.Allow("ada", List.of("room:1"), List.of(), null));
    assertEquals("{\"user\":\"ada\",\"listen\":[\"room:1\"],\"send\":[]}", pass.token());
    assertEquals(1, multivrs.realtime().send("room:1", "hello", Map.of("n", 1)));
    assertEquals("mail_1", multivrs.mail().send(new Mail.Email("a@example.com", "bo@example.com", "Hi").text("Hi")).id());
  }

  @Test
  void webhooks() {
    var body = env("WEBHOOK_BODY");
    var good = Map.of("webhook-id", env("WEBHOOK_ID"), "webhook-timestamp", env("WEBHOOK_TIMESTAMP"), "webhook-signature", env("WEBHOOK_SIGNATURE"));
    var old = Map.of("webhook-id", env("WEBHOOK_ID"), "webhook-timestamp", env("WEBHOOK_OLD_TIMESTAMP"), "webhook-signature", env("WEBHOOK_OLD_SIGNATURE"));
    var event = check(good, body);
    assertEquals("user.created evt_1", event.type() + " " + event.id());
    refused("invalid_webhook", () -> check(good, body + " "));
    refused("invalid_webhook", () -> check(old, body));
    refused("invalid_webhook", () -> check(Map.of(), body));
  }

  static Webhooks.Event check(Map<String, String> headers, String body) {
    return Webhooks.verify(headers::get, body.getBytes(StandardCharsets.UTF_8), env("WEBHOOK_SECRET"));
  }
}
