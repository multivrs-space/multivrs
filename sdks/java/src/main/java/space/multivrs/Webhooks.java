package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.function.Function;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Webhooks from Multivrs, checked before you trust them. */
public final class Webhooks {
  /** An older request could be someone sending it again. */
  private static final long TOLERANCE = 300;

  /** @param id the same on every try, so you can skip one you already handled */
  public record Event(String id, String type, Instant timestamp, JsonNode data) {}

  private Webhooks() {}

  /**
   * What happened. Also for what Auth asks before someone signs up or in.
   *
   * @param header finds a header by name, such as {@code request::getHeader}
   * @param body the request's own bytes, before anything reads them as JSON
   */
  public static Event verify(Function<String, String> header, byte[] body, String secret) {
    var id = check(header, body, secret);
    var event = Link.as(read(body), Event.class);
    return new Event(id, event.type(), event.timestamp(), event.data());
  }

  /** Log entries that log export sent, oldest first. */
  public static List<JsonNode> verifyLogs(Function<String, String> header, byte[] body, String secret) {
    check(header, body, secret);
    return Link.list(read(body), JsonNode.class);
  }

  private static JsonNode read(byte[] body) {
    try {
      return Link.JSON.readTree(body);
    } catch (IOException error) {
      throw wrong("The webhook isn't JSON");
    }
  }

  private static MultivrsException wrong(String message) {
    return new MultivrsException(400, "invalid_webhook", message);
  }

  private static String check(Function<String, String> header, byte[] body, String secret) {
    var id = header.apply("webhook-id");
    var at = header.apply("webhook-timestamp");
    var signatures = header.apply("webhook-signature");
    if (id == null || at == null || signatures == null) {
      throw wrong("This request isn't a signed webhook");
    }
    if (!at.matches("\\d{1,12}") || Math.abs(Instant.now().getEpochSecond() - Long.parseLong(at)) > TOLERANCE) {
      throw wrong("This webhook is too old, or this server's clock is wrong");
    }
    byte[] ours;
    try {
      var signer = Mac.getInstance("HmacSHA256");
      signer.init(new SecretKeySpec(Base64.getDecoder().decode(secret.strip().replaceFirst("^whsec_", "")), "HmacSHA256"));
      signer.update((id + "." + at + ".").getBytes(StandardCharsets.UTF_8));
      ours = ("v1," + Base64.getEncoder().encodeToString(signer.doFinal(body))).getBytes(StandardCharsets.US_ASCII);
    } catch (GeneralSecurityException | IllegalArgumentException error) {
      throw new MultivrsException(0, "config", "The webhook's signing secret isn't valid");
    }
    // Several while a secret is being replaced; any one will do.
    for (var one : signatures.split(" ")) {
      if (MessageDigest.isEqual(ours, one.getBytes(StandardCharsets.US_ASCII))) {
        return id;
      }
    }
    throw wrong("The webhook's signature doesn't match its secret");
  }
}
