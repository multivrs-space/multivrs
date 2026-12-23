package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;

/** Something Multivrs refused, or couldn't do. */
public final class MultivrsException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  private final int status;
  private final String code;
  private final transient JsonNode data;

  public MultivrsException(int status, String code, String message) {
    this(status, code, message, null, null);
  }

  MultivrsException(int status, String code, String message, JsonNode data, Throwable cause) {
    super(message, cause);
    this.status = status;
    this.code = code;
    this.data = data;
  }

  /** Refuse an upload, or anything else, in your own words. */
  public static MultivrsException refuse(String message) {
    return new MultivrsException(403, "forbidden", message);
  }

  /** Zero when there was no answer. */
  public int status() {
    return status;
  }

  /** Such as "forbidden", "conflict" or "not_found". */
  public String code() {
    return code;
  }

  /** What your function's own error came with, or null. */
  public JsonNode data() {
    return data;
  }
}
