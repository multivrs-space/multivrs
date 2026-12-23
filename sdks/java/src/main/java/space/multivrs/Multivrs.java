package space.multivrs;

import java.util.Map;
import java.util.function.Supplier;

/**
 * Every Multivrs product. Make one and share it: it's safe to use from many threads.
 *
 * <pre>{@code
 * var multivrs = new Multivrs(); // reads the MULTIVRS_… variables
 * List<Order> paid = multivrs.data().table("orders").where("status", "eq", "paid").rows(Order.class);
 * }</pre>
 */
public final class Multivrs {
  private final Map<String, String> settings;
  private final Supplier<Auth> auth;
  private final Supplier<Data> data;
  private final Supplier<Storage> storage;
  private final Supplier<Realtime> realtime;
  private final Supplier<Mail> mail;

  public Multivrs() {
    this(Map.of());
  }

  /** Settings by the name of their variable, such as {@code MULTIVRS_API_KEY}. The rest come from the environment. */
  public Multivrs(Map<String, String> settings) {
    this.settings = Map.copyOf(settings);
    var link = new Link();
    auth = once(() -> new Auth(link, need("MULTIVRS_AUTH_ISSUER"), need("MULTIVRS_AUTH_CLIENT_ID"), get("MULTIVRS_AUTH_SECRET_KEY")));
    data = once(() -> new Data(link, need("MULTIVRS_DATABASE_API_URL"), need("MULTIVRS_DATABASE_SECRET_KEY"), null));
    storage = once(() -> new Storage(link, api(), need("MULTIVRS_PROJECT_KEY")));
    realtime = once(() -> new Realtime(link, api(), need("MULTIVRS_PROJECT_KEY")));
    mail = once(() -> new Mail(link, api(), need("MULTIVRS_API_KEY")));
  }

  /** Who is signed in, and your users. */
  public Auth auth() {
    return auth.get();
  }

  /** Your database: tables, documents and functions. */
  public Data data() {
    return data.get();
  }

  public Storage storage() {
    return storage.get();
  }

  public Realtime realtime() {
    return realtime.get();
  }

  public Mail mail() {
    return mail.get();
  }

  private String get(String name) {
    var value = settings.getOrDefault(name, System.getenv(name));
    return value == null || value.isBlank() ? null : value;
  }

  private String need(String name) {
    var value = get(name);
    if (value == null) {
      throw new MultivrsException(0, "config", "Set " + name + ", or pass it to new Multivrs(…)");
    }
    return value;
  }

  private String api() {
    var url = get("MULTIVRS_API_URL");
    return Link.trimSlash(url == null ? "https://multivrs.space" : url);
  }

  /** Made when it's first asked for, so an app only sets what it uses. */
  private static <T> Supplier<T> once(Supplier<T> make) {
    return new Supplier<>() {
      private T made;

      @Override
      public synchronized T get() {
        if (made == null) {
          made = make.get();
        }
        return made;
      }
    };
  }
}
