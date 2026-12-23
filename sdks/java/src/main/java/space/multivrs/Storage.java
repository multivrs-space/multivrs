package space.multivrs;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Your project's files. */
public final class Storage {
  /** Public files open for anyone with the address. */
  public enum Visibility {
    @JsonProperty("public")
    PUBLIC,
    @JsonProperty("private")
    PRIVATE
  }

  public record File(String pathname, long size, String contentType, Visibility visibility, Instant updatedAt) {}

  /** @param cursor for the next page. Null at the end. */
  public record Files(List<File> files, String cursor) {}

  /**
   * What a browser would like to send.
   *
   * @param pathname what it asked for. Don't trust it: return your own.
   */
  public record UploadRequest(String pathname, String contentType, long size) {}

  /** Where an upload goes. */
  public record AllowedUpload(String pathname, Visibility visibility, boolean overwrite) {
    public AllowedUpload(String pathname) {
      this(pathname, Visibility.PUBLIC, false);
    }
  }

  private record Prepared(String uploadUrl, Map<String, String> headers, long expiresIn) {}

  private final Link link;
  private final String url;
  private final String key;

  Storage(Link link, String api, String key) {
    this.link = link;
    this.url = api + "/api/v1/storage/files";
    this.key = key;
  }

  private JsonNode call(String method, String path, Object body) {
    return link.json(method, url + path, Link.bearer(key), body);
  }

  public Files list(String prefix) {
    return list(prefix, null);
  }

  public Files list(String prefix, String cursor) {
    var query = Link.given("prefix", prefix, "cursor", cursor);
    return Link.as(call("GET", "?" + Link.query(List.copyOf(query.entrySet())), null), Files.class);
  }

  private Prepared prepare(AllowedUpload where, String contentType, long size) {
    var body =
        Link.given(
            "pathname", where.pathname(),
            "size", size,
            "contentType", contentType,
            "visibility", where.visibility(),
            "overwrite", where.overwrite());
    return Link.as(call("POST", "", body), Prepared.class);
  }

  private File complete(String pathname) {
    return Link.as(call("POST", "/complete", Map.of("pathname", pathname)), File.class);
  }

  /** Save a public file. */
  public File put(String pathname, byte[] content, String contentType) {
    return put(new AllowedUpload(pathname), content, contentType);
  }

  public File put(AllowedUpload where, byte[] content, String contentType) {
    var prepared = prepare(where, contentType, content.length);
    link.send("PUT", prepared.uploadUrl(), prepared.headers(), content, null);
    return complete(where.pathname());
  }

  /** An address for a file. */
  public String url(String pathname) {
    return call("POST", "/url", Map.of("pathname", pathname)).get("url").asText();
  }

  /** An address for a private file that stops working after so many seconds. */
  public String url(String pathname, int expiresIn) {
    return call("POST", "/url", Map.of("pathname", pathname, "expiresIn", expiresIn)).get("url").asText();
  }

  /** Delete files. Returns how many there were. */
  public long delete(String... pathnames) {
    return pathnames.length == 0 ? 0 : call("DELETE", "", Map.of("pathnames", pathnames)).get("deleted").asLong();
  }

  /**
   * Answer uploads from the browser. Give it the JSON your route got, and send back what it
   * returns, as JSON. {@code allow} decides who may upload what, and where it goes; throw {@link
   * MultivrsException#refuse} to refuse.
   */
  public JsonNode handleUpload(JsonNode body, Function<UploadRequest, AllowedUpload> allow) {
    if (body.path("ticket").isTextual()) {
      return Link.JSON.valueToTree(complete(allowedBy(body.get("ticket").asText())));
    }
    var type = body.path("contentType").asText("application/octet-stream");
    var asked = new UploadRequest(body.path("pathname").asText(""), type, body.path("size").asLong());
    var where = allow.apply(asked);
    var prepared = prepare(where, type, asked.size());
    return Link.JSON.valueToTree(
        Map.of(
            "headers", prepared.headers(),
            "ticket", ticket(where.pathname(), prepared.expiresIn() * 2),
            "uploadUrl", prepared.uploadUrl()));
  }

  private byte[] sign(String body) {
    try {
      var signer = Mac.getInstance("HmacSHA256");
      signer.init(new SecretKeySpec(("upload-ticket:" + key).getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return signer.doFinal(body.getBytes(StandardCharsets.US_ASCII));
    } catch (GeneralSecurityException error) {
      throw new IllegalStateException(error);
    }
  }

  /** Lets a browser finish the one upload it was allowed to start. */
  private String ticket(String pathname, long seconds) {
    var encode = Base64.getUrlEncoder().withoutPadding();
    var says = Map.of("expires", System.currentTimeMillis() + seconds * 1000, "pathname", pathname);
    var body = encode.encodeToString(Link.JSON.valueToTree(says).toString().getBytes(StandardCharsets.UTF_8));
    return body + "." + encode.encodeToString(sign(body));
  }

  private String allowedBy(String ticket) {
    var parts = ticket.split("\\.", -1);
    try {
      var decode = Base64.getUrlDecoder();
      if (parts.length == 2 && MessageDigest.isEqual(sign(parts[0]), decode.decode(parts[1]))) {
        var says = Link.JSON.readTree(decode.decode(parts[0]));
        if (says.get("expires").asLong() > System.currentTimeMillis()) {
          return says.get("pathname").asText();
        }
      }
    } catch (IllegalArgumentException | IOException unreadable) {
      // Refused below, like any other that isn't ours.
    }
    throw MultivrsException.refuse("That upload ran out");
  }
}
