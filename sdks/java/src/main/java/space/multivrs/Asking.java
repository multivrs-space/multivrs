package space.multivrs;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** A question. Each step gives a new one, so any can be kept and shared. */
abstract class Asking<Q> {
  final Data data;
  final String path;
  final List<Map.Entry<String, String>> filters;
  final Map<String, String> shape;

  Asking(Data data, String path, List<Map.Entry<String, String>> filters, Map<String, String> shape) {
    this.data = data;
    this.path = path;
    this.filters = filters;
    this.shape = shape;
  }

  abstract Q next(List<Map.Entry<String, String>> filters, Map<String, String> shape);

  Q filter(String filter) {
    return add("filter", filter);
  }

  Q add(String name, String value) {
    var all = new ArrayList<>(filters);
    all.add(Map.entry(name, value));
    return next(all, shape);
  }

  Q shaped(String name, Object value) {
    var all = new LinkedHashMap<>(shape);
    all.put(name, value.toString());
    return next(filters, all);
  }

  List<Map.Entry<String, String>> steps() {
    var all = new ArrayList<>(filters);
    all.addAll(shape.entrySet());
    return all;
  }

  static String json(Object value) {
    return Link.JSON.valueToTree(value).toString();
  }
}
