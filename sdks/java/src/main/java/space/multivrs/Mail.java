package space.multivrs;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/** Sends email. */
public final class Mail {
  public record Sent(String id, String status) {}

  @JsonInclude(JsonInclude.Include.NON_NULL)
  record Attachment(String filename, byte[] content, String contentType) {}

  /** An email. {@code new Mail.Email("Ada <ada@example.com>", "bo@example.com", "Hi").text("Hello")} */
  @JsonInclude(JsonInclude.Include.NON_EMPTY)
  public static final class Email {
    public final String from;
    public final List<String> to;
    public final String subject;
    public final List<String> cc = new ArrayList<>();
    public final List<String> bcc = new ArrayList<>();
    public final List<String> replyTo = new ArrayList<>();
    public final List<Object> attachments = new ArrayList<>();
    public String html;
    public String text;
    public Instant scheduledAt;

    public Email(String from, String to, String subject) {
      this(from, List.of(to), subject);
    }

    public Email(String from, List<String> to, String subject) {
      this.from = from;
      this.to = List.copyOf(to);
      this.subject = subject;
    }

    public Email html(String html) {
      this.html = html;
      return this;
    }

    public Email text(String text) {
      this.text = text;
      return this;
    }

    public Email cc(String... people) {
      cc.addAll(List.of(people));
      return this;
    }

    public Email bcc(String... people) {
      bcc.addAll(List.of(people));
      return this;
    }

    public Email replyTo(String... people) {
      replyTo.addAll(List.of(people));
      return this;
    }

    /** The type can be null. */
    public Email attach(String filename, byte[] content, String contentType) {
      attachments.add(new Attachment(filename, content, contentType));
      return this;
    }

    /** Send it later. */
    public Email scheduledAt(Instant when) {
      this.scheduledAt = when;
      return this;
    }
  }

  private final Link link;
  private final String api;
  private final String key;

  Mail(Link link, String api, String key) {
    this.link = link;
    this.api = api;
    this.key = key;
  }

  public Sent send(Email email) {
    return Link.as(link.json("POST", api + "/api/v1/mail/send", Link.bearer(key), email).get("data"), Sent.class);
  }
}
