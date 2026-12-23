package space.multivrs;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Made where the document is, so two people's don't undo each other. */
public final class Changes {
  private final Map<String, Object> set = new LinkedHashMap<>();
  private final Map<String, Number> increment = new LinkedHashMap<>();
  private final Map<String, Object> push = new LinkedHashMap<>();
  private final List<String> remove = new ArrayList<>();

  public static Changes set(String field, Object value) {
    return new Changes().andSet(field, value);
  }

  public static Changes increment(String field, Number by) {
    return new Changes().andIncrement(field, by);
  }

  /** Add to the end of a list. */
  public static Changes push(String field, Object value) {
    return new Changes().andPush(field, value);
  }

  public static Changes remove(String field) {
    return new Changes().andRemove(field);
  }

  public Changes andSet(String field, Object value) {
    set.put(field, value);
    return this;
  }

  public Changes andIncrement(String field, Number by) {
    increment.put(field, by);
    return this;
  }

  public Changes andPush(String field, Object value) {
    push.put(field, value);
    return this;
  }

  public Changes andRemove(String field) {
    remove.add(field);
    return this;
  }

  Map<String, Object> all() {
    return Link.given(
        "set", set.isEmpty() ? null : set,
        "increment", increment.isEmpty() ? null : increment,
        "push", push.isEmpty() ? null : push,
        "remove", remove.isEmpty() ? null : remove);
  }
}
