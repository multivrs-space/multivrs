using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Multivrs;

/// <param name="Id">The same on every try, so you can skip one you already handled.</param>
public sealed record WebhookEvent(string Id, string Type, DateTimeOffset Timestamp, JsonElement Data);

/// <summary>Webhooks from Multivrs, checked before you trust them.</summary>
public static class Webhooks
{
    /// <summary>An older request could be someone sending it again.</summary>
    private const long Tolerance = 300;

    /// <summary>What happened. Also for what Auth asks before someone signs up or in.</summary>
    /// <param name="header">Finds a header: <c>name => request.Headers[name]</c>.</param>
    /// <param name="body">The request's own bytes, before anything reads them as JSON.</param>
    public static WebhookEvent Verify(Func<string, string?> header, ReadOnlySpan<byte> body, string secret)
    {
        var id = Check(header, body, secret);
        return JsonSerializer.Deserialize<WebhookEvent>(body, Link.Json)! with { Id = id };
    }

    /// <summary>Log entries that log export sent, oldest first.</summary>
    public static IReadOnlyList<JsonElement> VerifyLogs(Func<string, string?> header, ReadOnlySpan<byte> body, string secret)
    {
        Check(header, body, secret);
        return JsonSerializer.Deserialize<List<JsonElement>>(body)!;
    }

    private static MultivrsException Wrong(string message) => new(message, 400, "invalid_webhook");

    private static string Check(Func<string, string?> header, ReadOnlySpan<byte> body, string secret)
    {
        if (header("webhook-id") is not { Length: > 0 } id
            || header("webhook-timestamp") is not { Length: > 0 } at
            || header("webhook-signature") is not { Length: > 0 } signatures)
        {
            throw Wrong("This request isn't a signed webhook");
        }
        if (!uint.TryParse(at, out var seconds) || Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - seconds) > Tolerance)
        {
            throw Wrong("This webhook is too old, or this server's clock is wrong");
        }
        secret = secret.Trim();
        var key = Link.FromBase64Url(secret.StartsWith("whsec_", StringComparison.Ordinal) ? secret[6..] : secret);
        if (key is not { Length: > 0 })
        {
            throw new MultivrsException("The webhook's signing secret isn't valid", 0, "config");
        }
        byte[] signed = [.. Encoding.UTF8.GetBytes($"{id}.{at}."), .. body];
        var ours = HMACSHA256.HashData(key, signed);
        var wanted = Encoding.ASCII.GetBytes($"v1,{Convert.ToBase64String(ours)}");
        // Several while a secret is being replaced; any one will do.
        foreach (var one in signatures.Split(' '))
        {
            if (CryptographicOperations.FixedTimeEquals(wanted, Encoding.ASCII.GetBytes(one)))
            {
                return id;
            }
        }
        throw Wrong("The webhook's signature doesn't match its secret");
    }
}
