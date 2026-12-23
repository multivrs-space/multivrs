package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Your database: tables, documents and your functions. */
public final class Data {
  private final Link link;
  private final String url;
  private final String key;
  private final String token;

  Data(Link link, String url, String key, String token) {
    this.link = link;
    this.url = Link.trimSlash(url);
    this.key = key;
    this.token = token;
  }

  /** The same database as the person whose access token this is, under your access rules. */
  public Data asUser(String token) {
    return new Data(link, url, key, token);
  }

  public Table table(String name) {
    return new Table(this, Link.path(name), List.of(), Map.of());
  }

  /** Documents that hold a {@code type}: a record or class of your own, or {@code Map.class}. */
  public <T> Collection<T> documents(String collection, Class<T> type) {
    return new Collection<>(this, Link.path("documents", collection), type, List.of(), Map.of());
  }

  /** Run one of your functions: {@code run("messages.send", Map.of("room", "1"), Message.class)}. */
  public <T> T run(String function, Object args, Class<T> type) {
    var body = call("POST", Link.path("functions", function), List.of(), args == null ? Map.of() : args);
    return Link.as(body.get("data"), type);
  }

  /** The same, for one that gives back a list. */
  public <T> List<T> runList(String function, Object args, Class<T> type) {
    var body = call("POST", Link.path("functions", function), List.of(), args == null ? Map.of() : args);
    return Link.list(body.get("data"), type);
  }

  /**
   * Changes to documents that all happen, or none do. At most 100.
   *
   * <pre>{@code
   * data.batch(List.of(Map.of("do", "create", "collection", "logs", "data", Map.of("text", "Hi"))));
   * }</pre>
   */
  public void batch(List<? extends Map<String, ?>> changes) {
    if (!changes.isEmpty()) {
      call("POST", "documents/~batch", List.of(), changes);
    }
  }

  JsonNode call(String method, String path, List<Map.Entry<String, String>> steps, Object body) {
    var headers = new HashMap<>(Map.of("x-api-key", key));
    if (token != null) {
      headers.put("authorization", "Bearer " + token);
    }
    var query = steps.isEmpty() ? "" : "?" + Link.query(steps);
    return link.json(method, url + "/v1/" + path + query, headers, body);
  }
}
