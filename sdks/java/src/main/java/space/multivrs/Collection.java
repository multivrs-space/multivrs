package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Consumer;

/** A collection's documents, or some of them. */
public final class Collection<T> extends Asking<Collection<T>> {
  private final Class<T> type;

  Collection(Data data, String path, Class<T> type, List<Map.Entry<String, String>> filters, Map<String, String> shape) {
    super(data, path, filters, shape);
    this.type = type;
  }

  @Override
  Collection<T> next(List<Map.Entry<String, String>> filters, Map<String, String> shape) {
    return new Collection<>(data, path, type, filters, shape);
  }

  /** eq, neq, gt, gte, lt, lte, in or contains. A field inside another is {@code author.name}. */
  public Collection<T> where(String field, String operator, Object value) {
    return filter(json(Arrays.asList(field, operator, value)));
  }

  public Collection<T> order(String field, Order order) {
    return shaped("order", field + "." + order.text());
  }

  /** At most 1,000; 100 without it. */
  public Collection<T> limit(int documents) {
    return shaped("limit", documents);
  }

  public Collection<T> after(String next) {
    return shaped("after", next);
  }

  /** Documents with these words, best first, each with its score. */
  public Collection<T> search(String words) {
    return shaped("search", words);
  }

  /** Those whose vector is closest, closest first. With {@code search}, both count. */
  public Collection<T> near(String field, float[] vector) {
    return shaped("near", json(List.of(field, vector)));
  }

  public DocumentPage<T> page() {
    var body = data.call("GET", path, steps(), null);
    var documents = Link.list(body.get("data"), JsonNode.class).stream().map(this::read).toList();
    return new DocumentPage<>(documents, body.path("next").asText(null));
  }

  public List<Document<T>> list() {
    return page().documents();
  }

  public Optional<Document<T>> first() {
    return limit(1).list().stream().findFirst();
  }

  /** Every one, a page at a time, however many there are. */
  public void forEach(Consumer<Document<T>> then) {
    var query = this;
    while (query != null) {
      var page = query.page();
      page.documents().forEach(then);
      query = page.next() == null ? null : query.after(page.next());
    }
  }

  /** Throws with the code "not_found" if it isn't there. */
  public Document<T> get(String id) {
    return one("GET", id, null, null);
  }

  public Document<T> create(Object body) {
    return read(data.call("POST", path, List.of(), body).get("data"));
  }

  /** Replace the whole document, or make it if it isn't there. */
  public Document<T> set(String id, Object body) {
    return one("PUT", id, body, null);
  }

  /** Only if the document is still at that version. Throws with the code "conflict" if it isn't. */
  public Document<T> set(String id, Object body, long version) {
    return one("PUT", id, body, version);
  }

  public Document<T> update(String id, Changes changes) {
    return one("PATCH", id, changes.all(), null);
  }

  public Document<T> update(String id, Changes changes, long version) {
    return one("PATCH", id, changes.all(), version);
  }

  public void delete(String id) {
    call("DELETE", id, null, null);
  }

  public void delete(String id, long version) {
    call("DELETE", id, null, version);
  }

  private Document<T> one(String method, String id, Object body, Long version) {
    return read(call(method, id, body, version));
  }

  private JsonNode call(String method, String id, Object body, Long version) {
    List<Map.Entry<String, String>> steps = version == null ? List.of() : List.of(Map.entry("version", version.toString()));
    return data.call(method, path + "/" + Link.path(id), steps, body).get("data");
  }

  private Document<T> read(JsonNode one) {
    return new Document<>(
        one.get("_id").asText(),
        one.get("_version").asLong(),
        Instant.parse(one.get("_createdAt").asText()),
        Instant.parse(one.get("_updatedAt").asText()),
        one.hasNonNull("_score") ? one.get("_score").asDouble() : null,
        Link.as(one, type));
  }
}
