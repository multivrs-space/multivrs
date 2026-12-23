using System.Text.Json;

namespace Multivrs;

/// <summary>One page, and how many there are in all.</summary>
public sealed record Page<T>(IReadOnlyList<T> Data, long Total);

/// <summary>Someone who uses your app.</summary>
public sealed record User(string Id)
{
    public string? ExternalId { get; init; }
    public string? Email { get; init; }
    public string? Username { get; init; }
    public string? Name { get; init; }
    public string? ImageUrl { get; init; }
    public bool Banned { get; init; }
    public bool Guest { get; init; }
    public JsonElement? PublicMetadata { get; init; }
    public JsonElement? PrivateMetadata { get; init; }
    public JsonElement? UnsafeMetadata { get; init; }
    public DateTimeOffset? CreatedAt { get; init; }
}

/// <summary>What to change. What isn't given stays as it is.</summary>
public sealed record UserChanges
{
    public string? ExternalId { get; init; }
    public string? Username { get; init; }
    public string? Name { get; init; }
    public string? ImageUrl { get; init; }
    public object? PublicMetadata { get; init; }
    public object? PrivateMetadata { get; init; }
    public object? UnsafeMetadata { get; init; }
}

/// <summary>A link that signs whoever opens it in, once.</summary>
public sealed record SignInLink(string Url, string Token);

/// <summary>Who was brought over, and who was left out and why.</summary>
public sealed record ImportResult(IReadOnlyList<ImportedPerson> Created, IReadOnlyList<SkippedPerson> Skipped);

/// <param name="Index">Where they were in your list.</param>
public sealed record ImportedPerson(int Index, string Id);

/// <param name="Index">Where they were in your list.</param>
public sealed record SkippedPerson(int Index, string Reason);

/// <summary>Your app's users. Needs the secret key.</summary>
public sealed class Users
{
    private readonly Auth _auth;

    internal Users(Auth auth) => _auth = auth;

    /// <param name="externalId">Your own id for them.</param>
    public Task<Page<User>> ListAsync(int? limit = null, int? offset = null, string? email = null, string? externalId = null, CancellationToken cancel = default) =>
        _auth.CallAsync<Page<User>>(HttpMethod.Get, ["users"], cancel, null, ("limit", limit), ("offset", offset), ("email", email), ("external_id", externalId));

    public Task<User> GetAsync(string id, CancellationToken cancel = default) =>
        _auth.CallAsync<User>(HttpMethod.Get, ["users", id], cancel);

    public Task<User> UpdateAsync(string id, UserChanges changes, CancellationToken cancel = default) =>
        _auth.CallAsync<User>(HttpMethod.Patch, ["users", id], cancel, changes);

    public Task DeleteAsync(string id, CancellationToken cancel = default) =>
        _auth.CallAsync(HttpMethod.Delete, ["users", id], cancel);

    /// <summary>The organizations they're in, with their role in each.</summary>
    public async Task<IReadOnlyList<JsonElement>> OrganizationsAsync(string id, CancellationToken cancel = default) =>
        (await _auth.CallAsync<Page<JsonElement>>(HttpMethod.Get, ["users", id, "organizations"], cancel).ConfigureAwait(false)).Data;

    public async Task<IReadOnlyList<JsonElement>> SessionsAsync(string id, CancellationToken cancel = default) =>
        (await _auth.CallAsync<Page<JsonElement>>(HttpMethod.Get, ["users", id, "sessions"], cancel).ConfigureAwait(false)).Data;

    /// <summary>A link that signs them in, once. Anyone who opens it is in.</summary>
    public Task<SignInLink> CreateSignInTokenAsync(string id, int? expiresInMinutes = null, string? returnTo = null, CancellationToken cancel = default) =>
        _auth.CallAsync<SignInLink>(HttpMethod.Post, ["users", id, "sign-in-tokens"], cancel, new { expiresInMinutes, returnTo });

    /// <summary>A link that signs one of your own people in as this user.</summary>
    /// <param name="actor">Who is doing it: your own id or name for them.</param>
    public Task<SignInLink> ActAsAsync(string id, string actor, int? sessionMinutes = null, string? returnTo = null, CancellationToken cancel = default) =>
        _auth.CallAsync<SignInLink>(HttpMethod.Post, ["users", id, "act-as"], cancel, new { actor, sessionMinutes, returnTo });

    /// <summary>Bring people over from another service, with their passwords. Any number.</summary>
    public async Task<ImportResult> ImportAsync(IEnumerable<object> people, CancellationToken cancel = default)
    {
        var (created, skipped, start) = (new List<ImportedPerson>(), new List<SkippedPerson>(), 0);
        foreach (var some in people.Chunk(100))
        {
            var done = await _auth.CallAsync<ImportResult>(HttpMethod.Post, ["users", "import"], cancel, new { users = some }).ConfigureAwait(false);
            created.AddRange(done.Created.Select(one => one with { Index = one.Index + start }));
            skipped.AddRange(done.Skipped.Select(one => one with { Index = one.Index + start }));
            start += some.Length;
        }
        return new ImportResult(created, skipped);
    }
}
