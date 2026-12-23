namespace Multivrs;

/// <summary>An email.</summary>
public sealed record Email
{
    public required string From { get; init; }
    public required IReadOnlyList<string> To { get; init; }
    public required string Subject { get; init; }
    public string? Html { get; init; }
    public string? Text { get; init; }
    public IReadOnlyList<string>? Cc { get; init; }
    public IReadOnlyList<string>? Bcc { get; init; }
    public IReadOnlyList<string>? ReplyTo { get; init; }
    public IReadOnlyList<Attachment> Attachments { get; init; } = [];
    /// <summary>Send it later.</summary>
    public DateTimeOffset? ScheduledAt { get; init; }
}

public sealed record Attachment(string Filename, byte[] Content, string? ContentType = null);

public sealed record SentEmail(string Id, string Status);

/// <summary>Sends email.</summary>
public sealed class Mail
{
    private readonly Link _link;
    private readonly string _api;
    private readonly string _key;

    internal Mail(Link link, string api, string key) => (_link, _api, _key) = (link, api, key);

    public async Task<SentEmail> SendAsync(Email email, CancellationToken cancel = default)
    {
        var sent = await _link.SendAsync(HttpMethod.Post, $"{_api}/api/v1/mail/send", _key, email, Link.Given, cancel).ConfigureAwait(false);
        return Link.As<SentEmail>(sent.GetProperty("data"), Link.Json);
    }
}
