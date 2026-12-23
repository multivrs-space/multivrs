package space.multivrs;

import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/** A table's rows, or some of them. */
public final class Table extends Asking<Table> {
  Table(Data data, String path, List<Map.Entry<String, String>> filters, Map<String, String> shape) {
    super(data, path, filters, shape);
  }

  @Override
  Table next(List<Map.Entry<String, String>> filters, Map<String, String> shape) {
    return new Table(data, path, filters, shape);
  }

  /** eq, neq, gt, gte, lt, lte, like or ilike. */
  public Table where(String column, String operator, Object value) {
    return filter(column + "." + operator + "." + value);
  }

  public Table whereIn(String column, java.util.Collection<?> values) {
    return filter(column + ".in." + json(values.stream().map(String::valueOf).toList()));
  }

  public Table whereNull(String column) {
    return filter(column + ".is.null");
  }

  public Table whereNotNull(String column) {
    return filter(column + ".is.not_null");
  }

  /** One of the tests {@link #whereAny} takes. */
  public static final class Test {
    private final String text;

    private Test(String text) {
      this.text = text;
    }

    /** The operators {@link Table#where} takes. */
    public static Test is(String column, String operator, Object value) {
      return new Test(column + "." + operator + "." + value);
    }

    public static Test in(String column, java.util.Collection<?> values) {
      return new Test(column + ".in." + json(values.stream().map(String::valueOf).toList()));
    }

    public static Test isNull(String column) {
      return new Test(column + ".is.null");
    }
  }

  /** Rows for which at least one of these is so. */
  public Table whereAny(Test... tests) {
    return add("any", json(Stream.of(tests).map(test -> test.text).toList()));
  }

  /** Rows with all these words in these columns, best first. The last may be half typed. */
  public Table search(String words, String... columns) {
    return add("search", json(List.of(words, columns)));
  }

  /** Closest first to this vector, by a column that holds vectors. */
  public Table near(String column, float... vector) {
    return shaped("near", json(List.of(column, vector)));
  }

  /** Each row with those of another table that a foreign key joins to it. */
  public Table with(String other) {
    return with(data.table(other), Joining.USUAL);
  }

  /** The same, for only some of its rows or columns. */
  public Table with(Table other) {
    return with(other, Joining.USUAL);
  }

  public Table with(Table other, Joining how) {
    var query =
        other.steps().stream()
            .map(step -> step.getKey() + "=" + URLEncoder.encode(step.getValue(), StandardCharsets.UTF_8))
            .collect(Collectors.joining("&"));
    var one = new LinkedHashMap<String, Object>();
    one.put("table", URLDecoder.decode(other.path.replace("+", "%2B"), StandardCharsets.UTF_8));
    one.put("called", how.as());
    one.put("by", how.by());
    one.put("many", how.many());
    one.put("query", query);
    var before = shape.get("with");
    // Already a list, so this goes on its end.
    var all = before == null ? "[" : before.substring(0, before.length() - 1) + ",";
    return shaped("with", all + json(one) + "]");
  }

  /**
   * How another table goes with this one.
   *
   * @param as what to call it in each row; its own name when null
   * @param by the foreign key's column, where there are several
   * @param many for a table that points at itself: the rows that point at this one
   */
  public record Joining(String as, String by, boolean many) {
    public static final Joining USUAL = new Joining(null, null, false);

    public static Joining as(String name) {
      return new Joining(name, null, false);
    }

    public Joining withBy(String column) {
      return new Joining(as, column, many);
    }

    public Joining withMany() {
      return new Joining(as, by, true);
    }
  }

  /** What to work out about the rows: {@code Totals.count().andBy("status").andSum("price")}. */
  public static final class Totals {
    private final Map<String, Object> what;

    private Totals(Map<String, Object> what) {
      this.what = what;
    }

    private Totals and(String name, Object value) {
      var all = new LinkedHashMap<>(what);
      all.put(name, value);
      return new Totals(all);
    }

    public static Totals count() {
      return new Totals(Map.of("count", true));
    }

    /** One answer for each different value of these. */
    public Totals andBy(String... columns) {
      return and("by", columns);
    }

    public Totals andSum(String... columns) {
      return and("sum", columns);
    }

    public Totals andAverage(String... columns) {
      return and("average", columns);
    }

    public Totals andLeast(String... columns) {
      return and("least", columns);
    }

    public Totals andMost(String... columns) {
      return and("most", columns);
    }
  }

  /** Numbers about the rows, each a {@code type} or a {@code Map}: status, count, sum.price. */
  public <T> List<T> totals(Totals totals, Class<T> type) {
    var steps = new ArrayList<>(filters);
    steps.add(Map.entry("totals", json(totals.what)));
    return Link.list(data.call("GET", path, steps, null).get("data"), type);
  }

  /** Again for a second column, for rows where the first is the same. */
  public Table order(String column, Order order) {
    var before = shape.containsKey("order") ? shape.get("order") + "," : "";
    return shaped("order", before + column + "." + order.text());
  }

  /** At most 1,000, which is also what you get without it. */
  public Table limit(int rows) {
    return shaped("limit", rows);
  }

  public Table offset(int rows) {
    return shaped("offset", rows);
  }

  /** Only these columns. */
  public Table select(String... columns) {
    return shaped("select", String.join(",", columns));
  }

  /** The rows, each a {@code type}: a record or class of your own, or {@code Map.class}. */
  public <T> List<T> rows(Class<T> type) {
    return Link.list(data.call("GET", path, steps(), null).get("data"), type);
  }

  public <T> Optional<T> first(Class<T> type) {
    return limit(1).rows(type).stream().findFirst();
  }

  public long count() {
    var steps = new ArrayList<>(filters);
    steps.add(Map.entry("limit", "0"));
    steps.add(Map.entry("count", "true"));
    return counted("GET", steps, null);
  }

  /** Change the rows. Needs a {@code where}. Returns how many changed. */
  public long update(Object changes) {
    return counted("PATCH", filters, changes);
  }

  /** Delete the rows. Needs a {@code where}. Returns how many there were. */
  public long delete() {
    return counted("DELETE", filters, null);
  }

  /** Add a row, or a list of them. Returns how many. */
  public long insert(Object rows) {
    return counted("POST", List.of(), rows);
  }

  /** Add one row and get it back, with what the database filled in. */
  public <T> T create(Object row, Class<T> type) {
    var body = data.call("POST", path, List.of(Map.entry("select", "*")), row);
    return Link.as(body.path("data").path(0), type);
  }

  /** Add rows, or change those already there by these columns. */
  public long upsert(Object rows, String... by) {
    return counted("POST", List.of(Map.entry("on_conflict", String.join(",", by))), rows);
  }

  private long counted(String method, List<Map.Entry<String, String>> steps, Object body) {
    return data.call(method, path, steps, body).get("count").asLong();
  }
}
