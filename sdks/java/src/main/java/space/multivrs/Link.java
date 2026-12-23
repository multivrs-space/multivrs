package space.multivrs;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JavaType;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.databind.json.JsonMapper;
import com.fasterxml.jackson.databind.node.NullNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/** Requests, and what their answers mean. */
final class Link {
  static final ObjectMapper JSON =
      JsonMapper.builder()
          .addModule(new JavaTimeModule())
          .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
          .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
          .serializationInclusion(JsonInclude.Include.ALWAYS)
          .build();

  private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

  JsonNode json(String method, String url, Map<String, String> headers, Object body) {
    if (body == null) {
      return send(method, url, headers, null, null);
    }
    try {
      return send(method, url, headers, JSON.writeValueAsBytes(body), "application/json");
    } catch (JsonProcessingException error) {
      throw new IllegalArgumentException("That can't be written as JSON", error);
    }
  }

  JsonNode form(String url, Map<String, String> headers, Map<String, String> form) {
    var body = query(List.copyOf(form.entrySet())).getBytes(StandardCharsets.UTF_8);
    return send("POST", url, headers, body, "application/x-www-form-urlencoded");
  }

  JsonNode send(String method, String url, Map<String, String> headers, byte[] body, String type) {
    var content = body == null ? BodyPublishers.noBody() : BodyPublishers.ofByteArray(body);
    var request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(30)).method(method, content);
    headers.forEach(
        (name, value) -> {
          // Java sets this one itself, and won't have it given.
          if (!name.equalsIgnoreCase("content-length")) {
            request.setHeader(name, value);
          }
        });
    if (type != null) {
      request.setHeader("content-type", type);
    }
    try {
      var answer = client.send(request.build(), BodyHandlers.ofByteArray());
      if (answer.statusCode() / 100 != 2) {
        throw refusal(answer.statusCode(), answer.body());
      }
      return answer.body().length == 0 ? NullNode.instance : JSON.readTree(answer.body());
    } catch (InterruptedException error) {
      Thread.currentThread().interrupt();
      throw new MultivrsException(0, "interrupted", "Stopped before Multivrs answered", null, error);
    } catch (IOException error) {
      throw new MultivrsException(0, "unreachable", "Multivrs can't be reached: " + error, null, error);
    }
  }

  private static MultivrsException refusal(int status, byte[] text) {
    var usual = "Multivrs answered " + status;
    JsonNode body;
    try {
      body = JSON.readTree(text);
    } catch (IOException notJson) {
      return new MultivrsException(status, "unknown", usual);
    }
    var error = body.path("error");
    if (error.isTextual()) {
      return new MultivrsException(status, error.asText(), body.path("error_description").asText(error.asText()));
    }
    var message = error.path("details").path(0).path("message").asText(error.path("message").asText(usual));
    return new MultivrsException(status, error.path("code").asText("unknown"), message, error.get("data"), null);
  }

  static <T> T as(JsonNode node, Class<T> type) {
    return as(node, JSON.constructType(type));
  }

  static <T> List<T> list(JsonNode node, Class<T> type) {
    return as(node, JSON.getTypeFactory().constructCollectionType(List.class, type));
  }

  private static <T> T as(JsonNode node, JavaType type) {
    try {
      return JSON.readerFor(type).readValue(node);
    } catch (IOException error) {
      throw new MultivrsException(0, "unexpected", "The answer doesn't fit " + type.getRawClass().getSimpleName(), null, error);
    }
  }

  static String query(List<? extends Map.Entry<String, ?>> steps) {
    return steps.stream()
        .filter(step -> step.getValue() != null)
        .map(step -> step.getKey() + "=" + encode(step.getValue().toString()))
        .collect(Collectors.joining("&"));
  }

  static String path(String... parts) {
    return List.of(parts).stream().map(Link::encode).collect(Collectors.joining("/"));
  }

  private static String encode(String text) {
    return URLEncoder.encode(text, StandardCharsets.UTF_8).replace("+", "%20");
  }

  /** Name, value, name, value… without those that weren't given. */
  static Map<String, Object> given(Object... pairs) {
    var all = new LinkedHashMap<String, Object>();
    for (var at = 0; at < pairs.length; at += 2) {
      if (pairs[at + 1] != null) {
        all.put((String) pairs[at], pairs[at + 1]);
      }
    }
    return all;
  }

  static Map<String, String> bearer(String key) {
    return Map.of("authorization", "Bearer " + key);
  }

  static String trimSlash(String url) {
    return url.replaceAll("/+$", "");
  }
}
