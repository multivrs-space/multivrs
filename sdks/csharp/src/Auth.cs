using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Multivrs;

/// <summary>What a token says.</summary>
/// <param name="Organization">Where they're working now.</param>
/// <param name="Actor">Which of your own people it really is, while they're signed in as this user.</param>
/// <param name="All">Everything, your own claims included.</param>
public sealed record Claims(string UserId, string SessionId, ActiveOrganization? Organization, string? Actor, JsonElement All)
{
    /// <summary>Whether they may, by the organization they're working in. Without one, never.</summary>
    public bool Allows(string? role = null, string? permission = null, string? team = null) =>
        Organization is { } org
        && (role is null || org.Role == role)
        && (permission is null || org.Permissions.Contains(permission))
        && (team is null || org.Teams.Contains(team));
}

/// <summary>The organization someone is working in.</summary>
public sealed record ActiveOrganization(string Id, string Slug, string Role)
{
    public IReadOnlyList<string> Permissions { get; init; } = [];
    public IReadOnlyList<string> Teams { get; init; } = [];
}

/// <summary>Send the browser to Url. Keep the other two until the callback, in a cookie only your server reads.</summary>
public sealed record SignIn(string Url, string State, string CodeVerifier);

/// <summary>What they see. The default is the usual page.</summary>
public sealed record SignInOptions
{
    /// <summary>Open on making an account.</summary>
    public bool SignUp { get; init; }
    /// <summary>Ask again, even if they're signed in.</summary>
    public bool ForceLogin { get; init; }
    /// <summary>Come straight back, signed in or not, without showing them anything.</summary>
    public bool Silent { get; init; }
    /// <summary>Straight to this one, such as "google".</summary>
    public string? Provider { get; init; }
    public string? Language { get; init; }
}

/// <param name="ExpiresIn">Seconds.</param>
public sealed record Tokens(string AccessToken, string? RefreshToken, string? IdToken, int ExpiresIn)
{
    /// <summary>Without the tokens, so none ends up in a log.</summary>
    public override string ToString() => $"Tokens {{ ExpiresIn = {ExpiresIn} }}";
}

/// <summary>Checks who is signed in, signs people in, and manages them.</summary>
public sealed class Auth
{
    private static readonly TimeSpan KeysLast = TimeSpan.FromMinutes(5);
    /// <summary>After an unknown key, wait this long before asking for them again.</summary>
    private static readonly TimeSpan Cooldown = TimeSpan.FromSeconds(10);
    private const double Leeway = 5;

    private readonly Link _link;
    private readonly string _issuer;
    private readonly string _clientId;
    private readonly string? _secretKey;
    private readonly SemaphoreSlim _asking = new(1);
    private volatile Keys? _keys;

    private sealed record Keys(long At, Dictionary<string, ECParameters> All)
    {
        internal TimeSpan Age => TimeSpan.FromMilliseconds(Environment.TickCount64 - At);
        internal bool Settles(string kid) => Age < KeysLast && (All.ContainsKey(kid) || Age < Cooldown);
    }

    internal Auth(Link link, string issuer, string clientId, string? secretKey)
    {
        (_link, _issuer, _clientId, _secretKey) = (link, issuer.TrimEnd('/'), clientId, secretKey);
        Users = new Users(this);
        Organizations = new Organizations(this);
    }

    public Users Users { get; }

    public Organizations Organizations { get; }

    /// <summary>Check an access token, with nothing sent anywhere. Throws if it isn't valid.</summary>
    public async Task<Claims> VerifyAsync(string token, CancellationToken cancel = default)
    {
        var parts = token.Split('.');
        if (parts.Length != 3 || Read(parts[0]) is not { } header || Read(parts[1]) is not { } claims || Link.FromBase64Url(parts[2]) is not { } signature)
        {
            throw Wrong("Malformed token.");
        }
        if (Said(header, "alg") != "ES256" || Said(header, "kid") is not { } kid || signature.Length != 64)
        {
            throw Wrong("Unexpected token type.");
        }
        var key = await KeyAsync(kid, cancel).ConfigureAwait(false) ?? throw Wrong("Token was signed with an unknown key.");
        using (var check = ECDsa.Create(key))
        {
            if (!check.VerifyData(Encoding.ASCII.GetBytes($"{parts[0]}.{parts[1]}"), signature, HashAlgorithmName.SHA256))
            {
                throw Wrong("Token signature does not match.");
            }
        }
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
        if (Said(claims, "iss") != _issuer)
        {
            throw Wrong("Token is from a different issuer.");
        }
        if (Said(claims, "aud") != _clientId)
        {
            throw Wrong("Token is for a different app.");
        }
        if (!(Number(claims, "exp") + Leeway > now))
        {
            throw new MultivrsException("Token has expired.", 401, "token_expired");
        }
        if (Number(claims, "nbf") - Leeway > now)
        {
            throw Wrong("Token is not valid yet.");
        }
        if (Said(claims, "sub") is not { } user || Said(claims, "sid") is not { } session)
        {
            throw Wrong("Token has no subject.");
        }
        var org = claims.TryGetProperty("org", out var place) ? Link.As<ActiveOrganization?>(place, Link.Snake) : null;
        var actor = claims.TryGetProperty("act", out var act) && act.ValueKind == JsonValueKind.Object ? Said(act, "sub") : null;
        return new Claims(user, session, org, actor, claims);
    }

    /// <summary>Who sent "Authorization: Bearer …", or null if nobody is signed in.</summary>
    public async Task<Claims?> FromHeaderAsync(string? authorization, CancellationToken cancel = default)
    {
        if (authorization?.StartsWith("bearer ", StringComparison.OrdinalIgnoreCase) != true)
        {
            return null;
        }
        try
        {
            return await VerifyAsync(authorization[7..].Trim(), cancel).ConfigureAwait(false);
        }
        catch (MultivrsException error) when (error.Status == 401)
        {
            return null;
        }
    }

    private static MultivrsException Wrong(string message) => new(message, 401, "invalid_token");

    private static JsonElement? Read(string part)
    {
        try
        {
            var value = JsonSerializer.Deserialize<JsonElement>(Link.FromBase64Url(part) ?? []);
            return value.ValueKind == JsonValueKind.Object ? value : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string? Said(JsonElement claims, string name) =>
        claims.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static double? Number(JsonElement claims, string name) =>
        claims.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetDouble() : null;

    private async Task<ECParameters?> KeyAsync(string kid, CancellationToken cancel)
    {
        if (_keys is not { } kept || !kept.Settles(kid))
        {
            await _asking.WaitAsync(cancel).ConfigureAwait(false);
            try
            {
                if (_keys is not { } meanwhile || !meanwhile.Settles(kid))
                {
                    _keys = await AskKeysAsync(cancel).ConfigureAwait(false);
                }
            }
            finally
            {
                _asking.Release();
            }
        }
        return _keys.All.TryGetValue(kid, out var key) ? key : null;
    }

    private async Task<Keys> AskKeysAsync(CancellationToken cancel)
    {
        var body = await _link.SendAsync(HttpMethod.Get, $"{_issuer}/.well-known/jwks.json", null, null, Link.Json, cancel).ConfigureAwait(false);
        var all = new Dictionary<string, ECParameters>();
        foreach (var key in body.GetProperty("keys").EnumerateArray())
        {
            if (Said(key, "crv") == "P-256"
                && Said(key, "kid") is { } kid
                && Link.FromBase64Url(Said(key, "x") ?? "") is { Length: 32 } x
                && Link.FromBase64Url(Said(key, "y") ?? "") is { Length: 32 } y)
            {
                all[kid] = new ECParameters { Curve = ECCurve.NamedCurves.nistP256, Q = new ECPoint { X = x, Y = y } };
            }
        }
        return new Keys(Environment.TickCount64, all);
    }

    /// <summary>Where to send someone to sign in. They come back to redirectUri.</summary>
    public SignIn SignIn(string redirectUri, SignInOptions? options = null)
    {
        options ??= new();
        var state = Link.Base64Url(RandomNumberGenerator.GetBytes(24));
        var verifier = Link.Base64Url(RandomNumberGenerator.GetBytes(48));
        var query = Link.Query([
            ("response_type", "code"),
            ("client_id", _clientId),
            ("redirect_uri", redirectUri),
            ("scope", "openid email profile"),
            ("state", state),
            ("code_challenge", Link.Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)))),
            ("code_challenge_method", "S256"),
            ("screen_hint", options.SignUp ? "sign_up" : null),
            ("prompt", options.Silent ? "none" : options.ForceLogin ? "login" : null),
            ("provider", options.Provider),
            ("ui_locales", options.Language),
        ]);
        return new SignIn($"{_issuer}/oauth/authorize{query}", state, verifier);
    }

    /// <summary>Swap the code your callback got for tokens. Check the state first.</summary>
    public Task<Tokens> ExchangeCodeAsync(string code, string codeVerifier, string redirectUri, CancellationToken cancel = default) =>
        TokensAsync(cancel, ("grant_type", "authorization_code"), ("code", code), ("code_verifier", codeVerifier), ("redirect_uri", redirectUri));

    /// <summary>New tokens for a session that's still live. The old refresh token stops working.</summary>
    public Task<Tokens> RefreshAsync(string refreshToken, CancellationToken cancel = default) =>
        TokensAsync(cancel, ("grant_type", "refresh_token"), ("refresh_token", refreshToken));

    /// <summary>End the session everywhere.</summary>
    public Task SignOutAsync(string refreshToken, CancellationToken cancel = default) =>
        OAuthAsync("revoke", cancel, ("token", refreshToken));

    /// <summary>Their name, email and picture, read with their own token.</summary>
    public Task<JsonElement> ProfileAsync(string accessToken, CancellationToken cancel = default) =>
        _link.SendAsync(HttpMethod.Get, $"{_issuer}/oauth/userinfo", accessToken, null, Link.Json, cancel);

    /// <summary>Is this session still live? For when a minute-old token isn't fresh enough.</summary>
    public Task<JsonElement> SessionAsync(string id, CancellationToken cancel = default) =>
        CallAsync(HttpMethod.Get, ["sessions", id], cancel);

    public Task RevokeSessionAsync(string id, CancellationToken cancel = default) =>
        CallAsync(HttpMethod.Post, ["sessions", id, "revoke"], cancel);

    private async Task<Tokens> TokensAsync(CancellationToken cancel, params (string, string)[] form) =>
        Link.As<Tokens>(await OAuthAsync("token", cancel, form).ConfigureAwait(false), Link.Snake);

    private Task<JsonElement> OAuthAsync(string path, CancellationToken cancel, params (string Name, string Value)[] form)
    {
        var all = form.Append(("client_id", _clientId)).Select(one => KeyValuePair.Create(one.Item1, one.Item2));
        var request = new HttpRequestMessage(HttpMethod.Post, $"{_issuer}/oauth/{path}") { Content = new FormUrlEncodedContent(all) };
        if (_secretKey is not null)
        {
            var pair = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{_clientId}:{_secretKey}"));
            request.Headers.Authorization = new AuthenticationHeaderValue("Basic", pair);
        }
        return _link.SendAsync(request, cancel);
    }

    internal Task<JsonElement> CallAsync(HttpMethod method, string[] path, CancellationToken cancel, object? body = null, params (string, object?)[] query)
    {
        var key = _secretKey ?? throw new MultivrsException("Set MULTIVRS_AUTH_SECRET_KEY to manage users", 0, "config");
        return _link.SendAsync(method, $"{_issuer}/v1/{Link.Path(path)}{Link.Query(query)}", key, body, Link.Snake, cancel);
    }

    internal async Task<T> CallAsync<T>(HttpMethod method, string[] path, CancellationToken cancel, object? body = null, params (string, object?)[] query) =>
        Link.As<T>(await CallAsync(method, path, cancel, body, query).ConfigureAwait(false), Link.Snake);
}
