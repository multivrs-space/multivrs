namespace Multivrs;

/// <summary>Lets one person into some channels. Give it to the browser as it is.</summary>
public sealed record Pass(string Url, string Token, DateTimeOffset ExpiresAt);

public sealed record Message(string Channel, string Event, object? Data);

/// <summary>Sends to people's browsers as it happens.</summary>
public sealed class Realtime
{
    private readonly Link _link;
    private readonly string _api;
    private readonly string _key;
    private Pass? _own;

    internal Realtime(Link link, string api, string key) => (_link, _api, _key) = (link, api, key);

    /// <summary>A pass for one person. Check who they are first. "room:*" is every channel starting "room:".</summary>
    /// <param name="expiresIn">Seconds: a minute to a day, an hour when left out.</param>
    public async Task<Pass> CreatePassAsync(string? user = null, string[]? listen = null, string[]? send = null, int? expiresIn = null, CancellationToken cancel = default)
    {
        var allow = new { user, listen = listen ?? [], send = send ?? [], expiresIn };
        return Link.As<Pass>(await _link.SendAsync(HttpMethod.Post, $"{_api}/api/v1/realtime/token", _key, allow, Link.Given, cancel).ConfigureAwait(false), Link.Json);
    }

    /// <summary>Send to a channel. Returns how many connections got it.</summary>
    public Task<long> SendAsync(string channel, string @event, object? data = null, CancellationToken cancel = default) =>
        SendAsync([new Message(channel, @event, data)], cancel);

    /// <summary>Up to 100 at once.</summary>
    public async Task<long> SendAsync(IReadOnlyCollection<Message> messages, CancellationToken cancel = default)
    {
        var pass = _own;
        if (pass is null || pass.ExpiresAt < DateTimeOffset.UtcNow.AddMinutes(1))
        {
            _own = pass = await CreatePassAsync(send: ["*"], cancel: cancel).ConfigureAwait(false);
        }
        // ws:// to http://, and wss:// to https://.
        var url = $"http{pass.Url[2..]}/publish";
        var sent = await _link.SendAsync(HttpMethod.Post, url, pass.Token, new { messages }, Link.Json, cancel).ConfigureAwait(false);
        return sent.GetProperty("delivered").GetInt64();
    }
}
