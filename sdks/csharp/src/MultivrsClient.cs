namespace Multivrs;

/// <summary>Settings. What isn't given is read from the variable named beside it.</summary>
public sealed class MultivrsOptions
{
    /// <summary>MULTIVRS_AUTH_ISSUER</summary>
    public string? AuthIssuer { get; set; }
    /// <summary>MULTIVRS_AUTH_CLIENT_ID</summary>
    public string? AuthClientId { get; set; }
    /// <summary>MULTIVRS_AUTH_SECRET_KEY</summary>
    public string? AuthSecretKey { get; set; }
    /// <summary>MULTIVRS_DATABASE_API_URL</summary>
    public string? DatabaseUrl { get; set; }
    /// <summary>MULTIVRS_DATABASE_SECRET_KEY</summary>
    public string? DatabaseKey { get; set; }
    /// <summary>MULTIVRS_PROJECT_KEY</summary>
    public string? ProjectKey { get; set; }
    /// <summary>MULTIVRS_API_KEY</summary>
    public string? ApiKey { get; set; }
    /// <summary>MULTIVRS_API_URL</summary>
    public string? ApiUrl { get; set; }
}

/// <summary>
/// Every Multivrs product. Make one and share it: it's safe to use from many threads.
/// <code>
/// var multivrs = new MultivrsClient(); // reads the MULTIVRS_… variables
/// var paid = await multivrs.Data.Table("orders").Where("status", "eq", "paid").RowsAsync&lt;Order&gt;();
/// </code>
/// </summary>
public sealed class MultivrsClient
{
    private readonly Lazy<Auth> _auth;
    private readonly Lazy<Data> _data;
    private readonly Lazy<Storage> _storage;
    private readonly Lazy<Realtime> _realtime;
    private readonly Lazy<Mail> _mail;

    /// <param name="options">Settings that aren't in the environment.</param>
    /// <param name="http">Your own, such as one from IHttpClientFactory.</param>
    public MultivrsClient(MultivrsOptions? options = null, HttpClient? http = null)
    {
        options ??= new();
        var link = new Link(http);
        // Made when first asked for, so an app only sets what it uses.
        _auth = Once(() => new Auth(
            link,
            Need(options.AuthIssuer, "MULTIVRS_AUTH_ISSUER"),
            Need(options.AuthClientId, "MULTIVRS_AUTH_CLIENT_ID"),
            Get(options.AuthSecretKey, "MULTIVRS_AUTH_SECRET_KEY")));
        _data = Once(() => new Data(
            link,
            Need(options.DatabaseUrl, "MULTIVRS_DATABASE_API_URL"),
            Need(options.DatabaseKey, "MULTIVRS_DATABASE_SECRET_KEY"),
            null));
        var api = (Get(options.ApiUrl, "MULTIVRS_API_URL") ?? "https://multivrs.space").TrimEnd('/');
        _storage = Once(() => new Storage(link, api, Need(options.ProjectKey, "MULTIVRS_PROJECT_KEY")));
        _realtime = Once(() => new Realtime(link, api, Need(options.ProjectKey, "MULTIVRS_PROJECT_KEY")));
        _mail = Once(() => new Mail(link, api, Need(options.ApiKey, "MULTIVRS_API_KEY")));
    }

    /// <summary>Who is signed in, and your users.</summary>
    public Auth Auth => _auth.Value;

    /// <summary>Your database: tables, documents and functions.</summary>
    public Data Data => _data.Value;

    /// <summary>Your project's files.</summary>
    public Storage Storage => _storage.Value;

    /// <summary>Sends to people's browsers as it happens.</summary>
    public Realtime Realtime => _realtime.Value;

    /// <summary>Sends email.</summary>
    public Mail Mail => _mail.Value;

    private static Lazy<T> Once<T>(Func<T> make) => new(make, LazyThreadSafetyMode.PublicationOnly);

    private static string? Get(string? given, string name)
    {
        var value = given ?? Environment.GetEnvironmentVariable(name);
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    private static string Need(string? given, string name) =>
        Get(given, name) ?? throw new MultivrsException($"Set {name}, or put it in MultivrsOptions", 0, "config");
}
