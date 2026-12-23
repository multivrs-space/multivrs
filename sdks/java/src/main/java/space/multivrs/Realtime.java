package space.multivrs;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/** Sends to people's browsers as it happens. */
public final class Realtime {
  /** Lets one person into some channels. Give it to the browser as it is. */
  public record Pass(String url, String token, Instant expiresAt) {}

  /**
   * What a pass allows. {@code room:*} is every channel starting {@code room:}.
   *
   * @param expiresIn seconds, a minute to a day, or null for an hour
   */
  @JsonInclude(JsonInclude.Include.NON_NULL)
  public record Allow(String user, List<String> listen, List<String> send, Integer expiresIn) {}

  public record Message(String channel, String event, Object data) {}

  private final Link link;
  private final String api;
  private final String key;
  private Pass own;

  Realtime(Link link, String api, String key) {
    this.link = link;
    this.api = api;
    this.key = key;
  }

  /** A pass for one person. Check who they are first. */
  public Pass createPass(Allow allow) {
    return Link.as(link.json("POST", api + "/api/v1/realtime/token", Link.bearer(key), allow), Pass.class);
  }

  /** Send to a channel. Returns how many connections got it. */
  public long send(String channel, String event, Object data) {
    return sendAll(List.of(new Message(channel, event, data)));
  }

  /** Up to 100 at once. */
  public long sendAll(List<Message> messages) {
    var pass = ownPass();
    var url = pass.url().replaceFirst("^ws", "http") + "/publish";
    return link.json("POST", url, Link.bearer(pass.token()), Map.of("messages", messages)).get("delivered").asLong();
  }

  private synchronized Pass ownPass() {
    if (own == null || own.expiresAt().isBefore(Instant.now().plusSeconds(60))) {
      own = createPass(new Allow(null, List.of(), List.of("*"), null));
    }
    return own;
  }
}
