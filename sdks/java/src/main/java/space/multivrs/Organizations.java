package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/**
 * The organizations in your app. Everywhere, an {@code organization} is its id or its slug, and a
 * null role is the usual one. Answers are the API's own JSON.
 */
public final class Organizations {
  private final Auth auth;

  Organizations(Auth auth) {
    this.auth = auth;
  }

  private JsonNode ask(Map<String, ?> query, String... path) {
    return auth.call("GET", query, null, at(path));
  }

  private static String[] at(String... path) {
    return Stream.concat(Stream.of("organizations"), Stream.of(path)).toArray(String[]::new);
  }

  private JsonNode call(String method, Object body, String... path) {
    return auth.call(method, Map.of(), body, at(path));
  }

  private static Page<JsonNode> page(JsonNode body) {
    return new Page<>(Link.list(body.get("data"), JsonNode.class), body.path("total").asLong());
  }

  public Page<JsonNode> list(int limit, int offset) {
    return page(ask(Map.of("limit", limit, "offset", offset)));
  }

  public JsonNode get(String organization) {
    return call("GET", null, organization);
  }

  public JsonNode create(String name) {
    return create(name, Map.of());
  }

  /** {@code created_by} in {@code more} is the id of the user to make its first admin. */
  public JsonNode create(String name, Map<String, ?> more) {
    var body = new LinkedHashMap<String, Object>(more);
    body.put("name", name);
    return call("POST", body);
  }

  public JsonNode update(String organization, Map<String, ?> changes) {
    return call("PATCH", changes, organization);
  }

  public void delete(String organization) {
    call("DELETE", null, organization);
  }

  public Page<JsonNode> members(String organization, int limit, int offset) {
    return page(ask(Map.of("limit", limit, "offset", offset), organization, "members"));
  }

  /** Straight in, with no email. */
  public void addMember(String organization, String userId, String role) {
    call("POST", Link.given("user_id", userId, "role", role), organization, "members");
  }

  public void setRole(String organization, String userId, String role) {
    call("PATCH", Map.of("role", role), organization, "members", userId);
  }

  public void removeMember(String organization, String userId) {
    call("DELETE", null, organization, "members", userId);
  }

  public JsonNode invitations(String organization) {
    return call("GET", null, organization, "invitations").get("data");
  }

  /** Email people a link to join. {@code skipped} says who it left out, and why. */
  public JsonNode invite(String organization, List<String> emails, String role) {
    return call("POST", Link.given("emails", emails, "role", role), organization, "invitations");
  }

  public void revokeInvitation(String organization, String id) {
    call("DELETE", null, organization, "invitations", id);
  }

  public JsonNode domains(String organization) {
    return call("GET", null, organization, "domains").get("data");
  }

  /** Its {@code record} is what they add to their DNS before {@link #verifyDomain}. */
  public JsonNode addDomain(String organization, String domain, String mode, String role) {
    return call("POST", Link.given("domain", domain, "mode", mode, "role", role), organization, "domains");
  }

  public JsonNode updateDomain(String organization, String id, Map<String, ?> changes) {
    return call("PATCH", changes, organization, "domains", id);
  }

  /** Look for its DNS record. Throws until it's there. */
  public JsonNode verifyDomain(String organization, String id) {
    return call("POST", null, organization, "domains", id, "verify");
  }

  public void removeDomain(String organization, String id) {
    call("DELETE", null, organization, "domains", id);
  }

  public JsonNode teams(String organization) {
    return call("GET", null, organization, "teams").get("data");
  }

  /** {@code slug} is what tokens call it, and never changes. Null to make one from the name. */
  public JsonNode createTeam(String organization, String name, String slug) {
    return call("POST", Link.given("name", name, "slug", slug), organization, "teams");
  }

  public JsonNode renameTeam(String organization, String id, String name) {
    return call("PATCH", Map.of("name", name), organization, "teams", id);
  }

  public void deleteTeam(String organization, String id) {
    call("DELETE", null, organization, "teams", id);
  }

  public void addToTeam(String organization, String id, String userId) {
    call("PUT", null, organization, "teams", id, "members", userId);
  }

  public void removeFromTeam(String organization, String id, String userId) {
    call("DELETE", null, organization, "teams", id, "members", userId);
  }
}
