package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Your app's users. Needs the secret key. */
public final class Users {
  private static final Map<String, Object> NOTHING = Map.of();

  /** A link that signs whoever opens it in, once. */
  public record SignInLink(String url, String token) {}

  /** Who was brought over, and who was left out and why. */
  public record Imported(List<Person> created, List<Skipped> skipped) {
    /** @param index where they were in your list */
    public record Person(int index, String id) {}

    public record Skipped(int index, String reason) {}
  }

  private final Auth auth;

  Users(Auth auth) {
    this.auth = auth;
  }

  public Page<User> list(int limit, int offset) {
    return page(Map.of("limit", limit, "offset", offset));
  }

  public Page<User> findByEmail(String email) {
    return page(Map.of("email", email));
  }

  /** By your own id for them. */
  public Page<User> findByExternalId(String externalId) {
    return page(Map.of("external_id", externalId));
  }

  private Page<User> page(Map<String, ?> query) {
    var body = auth.call("GET", query, null, "users");
    return new Page<>(Link.list(body.get("data"), User.class), body.path("total").asLong());
  }

  public User get(String id) {
    return Link.as(auth.call("GET", NOTHING, null, "users", id), User.class);
  }

  /**
   * Some of name, username, image_url, external_id, public_metadata, private_metadata and
   * unsafe_metadata.
   */
  public User update(String id, Map<String, ?> changes) {
    return Link.as(auth.call("PATCH", NOTHING, changes, "users", id), User.class);
  }

  public void delete(String id) {
    auth.call("DELETE", NOTHING, null, "users", id);
  }

  /** The organizations they're in, with their role in each. */
  public JsonNode organizations(String id) {
    return auth.call("GET", NOTHING, null, "users", id, "organizations").get("data");
  }

  public JsonNode sessions(String id) {
    return auth.call("GET", NOTHING, null, "users", id, "sessions").get("data");
  }

  /** A link that signs them in, once. Anyone who opens it is in. Null for the usual minutes, or page. */
  public SignInLink createSignInToken(String id, Integer expiresInMinutes, String returnTo) {
    var body = Link.given("expires_in_minutes", expiresInMinutes, "return_to", returnTo);
    return Link.as(auth.call("POST", NOTHING, body, "users", id, "sign-in-tokens"), SignInLink.class);
  }

  /** A link that signs one of your own people in as this user. {@code actor} is who. */
  public SignInLink actAs(String id, String actor, Integer sessionMinutes, String returnTo) {
    var body = Link.given("actor", actor, "session_minutes", sessionMinutes, "return_to", returnTo);
    return Link.as(auth.call("POST", NOTHING, body, "users", id, "act-as"), SignInLink.class);
  }

  /** Bring people over from another service, with their passwords. Any number. */
  public Imported importAll(List<? extends Map<String, ?>> people) {
    var created = new ArrayList<Imported.Person>();
    var skipped = new ArrayList<Imported.Skipped>();
    for (var start = 0; start < people.size(); start += 100) {
      var some = people.subList(start, Math.min(start + 100, people.size()));
      var done = Link.as(auth.call("POST", NOTHING, Map.of("users", some), "users", "import"), Imported.class);
      for (var one : done.created()) {
        created.add(new Imported.Person(one.index() + start, one.id()));
      }
      for (var one : done.skipped()) {
        skipped.add(new Imported.Skipped(one.index() + start, one.reason()));
      }
    }
    return new Imported(created, skipped);
  }
}
