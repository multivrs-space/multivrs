using System.Text.Json;

namespace Multivrs;

/// <summary>Something Multivrs refused, or couldn't do.</summary>
public sealed class MultivrsException(string message, int status, string code, JsonElement? data = null, Exception? inner = null)
    : Exception(message, inner)
{
    /// <summary>Zero when there was no answer.</summary>
    public int Status { get; } = status;

    /// <summary>Such as "forbidden", "conflict" or "not_found".</summary>
    public string Code { get; } = code;

    /// <summary>What your function's own error came with.</summary>
    public JsonElement? Details { get; } = data;

    /// <summary>Refuse an upload, or anything else, in your own words.</summary>
    public static MultivrsException Refuse(string message) => new(message, 403, "forbidden");
}
