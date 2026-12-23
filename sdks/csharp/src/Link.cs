using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace Multivrs;

/// <summary>Requests, and what their answers mean.</summary>
internal sealed class Link(HttpClient? given)
{
    /// <summary>camelCase, as your own types are read and written.</summary>
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>snake_case, as Auth speaks.</summary>
    internal static readonly JsonSerializerOptions Snake = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>camelCase, without what wasn't given.</summary>
    internal static readonly JsonSerializerOptions Given = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly HttpClient _http = given ?? new HttpClient(new SocketsHttpHandler
    {
        // So a changed address is noticed.
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    })
    { Timeout = TimeSpan.FromSeconds(30) };

    internal Task<JsonElement> SendAsync(
        HttpMethod method,
        string url,
        string? bearer,
        object? body,
        JsonSerializerOptions options,
        CancellationToken cancel)
    {
        var request = new HttpRequestMessage(method, url);
        if (bearer is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }
        if (body is not null)
        {
            request.Content = JsonContent.Create(body, body.GetType(), options: options);
        }
        return SendAsync(request, cancel);
    }

    internal async Task<JsonElement> SendAsync(HttpRequestMessage request, CancellationToken cancel)
    {
        using var _ = request;
        try
        {
            using var response = await _http.SendAsync(request, cancel).ConfigureAwait(false);
            var text = await response.Content.ReadAsByteArrayAsync(cancel).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                throw Refusal((int)response.StatusCode, text);
            }
            return text.Length == 0 ? default : JsonSerializer.Deserialize<JsonElement>(text);
        }
        catch (HttpRequestException error)
        {
            throw new MultivrsException($"Multivrs can't be reached: {error.Message}", 0, "unreachable", inner: error);
        }
        catch (TaskCanceledException error) when (!cancel.IsCancellationRequested)
        {
            throw new MultivrsException("Multivrs took too long to answer", 0, "unreachable", inner: error);
        }
    }

    private static MultivrsException Refusal(int status, byte[] text)
    {
        JsonNode? body = null;
        try
        {
            body = JsonNode.Parse(text);
        }
        catch (JsonException)
        {
            // The usual message will do.
        }
        var error = (body as JsonObject)?["error"];
        if (error is JsonValue)
        {
            var name = error.ToString();
            return new MultivrsException(body!["error_description"]?.ToString() ?? name, status, name);
        }
        var details = error?["details"] as JsonArray;
        var message = (details?.Count > 0 ? details[0]?["message"] : null) ?? error?["message"];
        return new MultivrsException(
            message?.ToString() ?? $"Multivrs answered {status}",
            status,
            error?["code"]?.ToString() ?? "unknown",
            error?["data"]?.Deserialize<JsonElement>());
    }

    internal static T As<T>(JsonElement element, JsonSerializerOptions options)
    {
        try
        {
            return element.Deserialize<T>(options)!;
        }
        catch (JsonException error)
        {
            throw new MultivrsException($"The answer doesn't fit {typeof(T).Name}: {error.Message}", 0, "unexpected", inner: error);
        }
    }

    internal static string Path(params string[] parts) => string.Join('/', parts.Select(Uri.EscapeDataString));

    internal static string Query(IEnumerable<(string Name, object? Value)> steps)
    {
        var all = from step in steps
                  where step.Value is not null
                  select $"{step.Name}={Uri.EscapeDataString(Text(step.Value))}";
        var query = string.Join('&', all);
        return query.Length == 0 ? "" : $"?{query}";
    }

    /// <summary>The same on every computer, whatever its language.</summary>
    internal static string Text(object? value) => value switch
    {
        bool yes => yes ? "true" : "false",
        DateTime or DateTimeOffset => ((IFormattable)value).ToString("o", null),
        IFormattable one => one.ToString(null, System.Globalization.CultureInfo.InvariantCulture),
        _ => value?.ToString() ?? "",
    };

    internal static string Base64Url(ReadOnlySpan<byte> bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    /// <summary>Null if it isn't any.</summary>
    internal static byte[]? FromBase64Url(string text)
    {
        var full = text.Replace('-', '+').Replace('_', '/');
        try
        {
            return Convert.FromBase64String(full.PadRight((full.Length + 3) / 4 * 4, '='));
        }
        catch (FormatException)
        {
            return null;
        }
    }
}
