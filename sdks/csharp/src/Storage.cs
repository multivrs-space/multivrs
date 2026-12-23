using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Multivrs;

/// <summary>Public files open for anyone with the address.</summary>
[JsonConverter(typeof(VisibilityConverter))]
public enum Visibility
{
    Public,
    Private,
}

internal sealed class VisibilityConverter() : JsonStringEnumConverter<Visibility>(JsonNamingPolicy.CamelCase);

public sealed record StoredFile(string Pathname, long Size, string ContentType, Visibility Visibility, DateTimeOffset UpdatedAt);

/// <param name="Cursor">For the next page. Null at the end.</param>
public sealed record StoredFiles(IReadOnlyList<StoredFile> Files, string? Cursor);

/// <summary>What a browser would like to send.</summary>
/// <param name="Pathname">What it asked for. Don't trust it: return your own.</param>
public sealed record UploadRequest(string Pathname, string ContentType, long Size);

/// <summary>Where an upload goes.</summary>
/// <param name="Overwrite">Replace a file already at that path.</param>
public sealed record AllowedUpload(string Pathname, Visibility Visibility = Visibility.Public, bool Overwrite = false);

/// <summary>Your project's files.</summary>
public sealed class Storage
{
    private readonly Link _link;
    private readonly string _url;
    private readonly string _key;

    private sealed record Prepared(string UploadUrl, Dictionary<string, string> Headers, long ExpiresIn);

    private sealed record Ticket(long Expires, string Pathname);

    internal Storage(Link link, string api, string key) => (_link, _url, _key) = (link, $"{api}/api/v1/storage/files", key);

    private async Task<T> CallAsync<T>(HttpMethod method, string path, object? body, CancellationToken cancel) =>
        Link.As<T>(await _link.SendAsync(method, _url + path, _key, body, Link.Given, cancel).ConfigureAwait(false), Link.Json);

    public Task<StoredFiles> ListAsync(string? prefix = null, string? cursor = null, int? limit = null, CancellationToken cancel = default) =>
        CallAsync<StoredFiles>(HttpMethod.Get, Link.Query([("prefix", prefix), ("cursor", cursor), ("limit", limit)]), null, cancel);

    /// <summary>Save a file.</summary>
    public async Task<StoredFile> PutAsync(string pathname, byte[] content, string? contentType = null, Visibility visibility = Visibility.Public, bool overwrite = false, CancellationToken cancel = default)
    {
        var prepared = await PrepareAsync(new(pathname, visibility, overwrite), contentType, content.LongLength, cancel).ConfigureAwait(false);
        var send = new HttpRequestMessage(HttpMethod.Put, prepared.UploadUrl) { Content = new ByteArrayContent(content) };
        foreach (var (name, value) in prepared.Headers)
        {
            if (!send.Headers.TryAddWithoutValidation(name, value))
            {
                send.Content.Headers.Remove(name);
                send.Content.Headers.TryAddWithoutValidation(name, value);
            }
        }
        await _link.SendAsync(send, cancel).ConfigureAwait(false);
        return await CompleteAsync(pathname, cancel).ConfigureAwait(false);
    }

    private Task<Prepared> PrepareAsync(AllowedUpload where, string? contentType, long size, CancellationToken cancel) =>
        CallAsync<Prepared>(HttpMethod.Post, "", new { where.Pathname, size, contentType, where.Visibility, where.Overwrite }, cancel);

    private Task<StoredFile> CompleteAsync(string pathname, CancellationToken cancel) =>
        CallAsync<StoredFile>(HttpMethod.Post, "/complete", new { pathname }, cancel);

    /// <summary>An address for a file. A private one's stops working after expiresIn seconds.</summary>
    public async Task<string> UrlAsync(string pathname, int? expiresIn = null, CancellationToken cancel = default) =>
        (await CallAsync<JsonElement>(HttpMethod.Post, "/url", new { pathname, expiresIn }, cancel).ConfigureAwait(false)).GetProperty("url").GetString()!;

    /// <summary>Delete files. Returns how many there were.</summary>
    public async Task<long> DeleteAsync(IReadOnlyCollection<string> pathnames, CancellationToken cancel = default) =>
        pathnames.Count == 0
            ? 0
            : (await CallAsync<JsonElement>(HttpMethod.Delete, "", new { pathnames }, cancel).ConfigureAwait(false)).GetProperty("deleted").GetInt64();

    /// <summary>
    /// Answer uploads from the browser. Give it the JSON your route got, and send back what it returns, as JSON.
    /// </summary>
    /// <param name="allow">Decides who may upload what, and where it goes. Throw MultivrsException.Refuse to refuse.</param>
    public async Task<object> HandleUploadAsync(JsonElement body, Func<UploadRequest, Task<AllowedUpload>> allow, CancellationToken cancel = default)
    {
        string? Said(string name) => body.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        if (Said("ticket") is { } ticket)
        {
            var pathname = AllowedBy(ticket) ?? throw MultivrsException.Refuse("That upload ran out");
            return await CompleteAsync(pathname, cancel).ConfigureAwait(false);
        }
        var size = body.TryGetProperty("size", out var bytes) && bytes.TryGetInt64(out var count) ? count : 0;
        var asked = new UploadRequest(Said("pathname") ?? "", Said("contentType") ?? "application/octet-stream", size);
        var where = await allow(asked).ConfigureAwait(false);
        var prepared = await PrepareAsync(where, asked.ContentType, size, cancel).ConfigureAwait(false);
        return new { headers = prepared.Headers, ticket = Sign(where.Pathname, prepared.ExpiresIn * 2), uploadUrl = prepared.UploadUrl };
    }

    private byte[] Signature(string body) =>
        HMACSHA256.HashData(Encoding.UTF8.GetBytes($"upload-ticket:{_key}"), Encoding.UTF8.GetBytes(body));

    /// <summary>Lets a browser finish the one upload it was allowed to start.</summary>
    private string Sign(string pathname, long seconds)
    {
        var says = new Ticket(DateTimeOffset.UtcNow.AddSeconds(seconds).ToUnixTimeMilliseconds(), pathname);
        var body = Link.Base64Url(JsonSerializer.SerializeToUtf8Bytes(says, Link.Json));
        return $"{body}.{Link.Base64Url(Signature(body))}";
    }

    private string? AllowedBy(string ticket)
    {
        var parts = ticket.Split('.');
        if (parts.Length != 2
            || Link.FromBase64Url(parts[1]) is not { } signature
            || !CryptographicOperations.FixedTimeEquals(signature, Signature(parts[0])))
        {
            return null;
        }
        var says = JsonSerializer.Deserialize<Ticket>(Link.FromBase64Url(parts[0]), Link.Json)!;
        return says.Expires > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() ? says.Pathname : null;
    }
}
