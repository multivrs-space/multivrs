using System.Text.Json;

namespace Multivrs;

/// <summary>
/// The organizations in your app. Everywhere, an organization is its id or its slug. What you send
/// is written in snake_case, so <c>new { ImageUrl = "…" }</c> is image_url.
/// </summary>
public sealed class Organizations
{
    private readonly Auth _auth;

    internal Organizations(Auth auth) => _auth = auth;

    private Task<JsonElement> At(HttpMethod method, CancellationToken cancel, object? body, params string[] path) =>
        _auth.CallAsync(method, ["organizations", .. path], cancel, body);

    private async Task<IReadOnlyList<JsonElement>> All(CancellationToken cancel, params string[] path) =>
        (await _auth.CallAsync<Page<JsonElement>>(HttpMethod.Get, ["organizations", .. path], cancel).ConfigureAwait(false)).Data;

    public Task<Page<JsonElement>> ListAsync(int? limit = null, int? offset = null, CancellationToken cancel = default) =>
        _auth.CallAsync<Page<JsonElement>>(HttpMethod.Get, ["organizations"], cancel, null, ("limit", limit), ("offset", offset));

    public Task<JsonElement> GetAsync(string organization, CancellationToken cancel = default) =>
        At(HttpMethod.Get, cancel, null, organization);

    /// <param name="createdBy">The id of the user to make its first admin.</param>
    public Task<JsonElement> CreateAsync(string name, string? slug = null, string? createdBy = null, string? imageUrl = null, object? publicMetadata = null, object? privateMetadata = null, CancellationToken cancel = default) =>
        At(HttpMethod.Post, cancel, new { name, slug, createdBy, imageUrl, publicMetadata, privateMetadata });

    public Task<JsonElement> UpdateAsync(string organization, object changes, CancellationToken cancel = default) =>
        At(HttpMethod.Patch, cancel, changes, organization);

    public Task DeleteAsync(string organization, CancellationToken cancel = default) =>
        At(HttpMethod.Delete, cancel, null, organization);

    public Task<Page<JsonElement>> MembersAsync(string organization, int? limit = null, int? offset = null, CancellationToken cancel = default) =>
        _auth.CallAsync<Page<JsonElement>>(HttpMethod.Get, ["organizations", organization, "members"], cancel, null, ("limit", limit), ("offset", offset));

    /// <summary>Straight in, with no email. The role is "member" unless you say.</summary>
    public Task AddMemberAsync(string organization, string userId, string? role = null, CancellationToken cancel = default) =>
        At(HttpMethod.Post, cancel, new { userId, role }, organization, "members");

    public Task SetRoleAsync(string organization, string userId, string role, CancellationToken cancel = default) =>
        At(HttpMethod.Patch, cancel, new { role }, organization, "members", userId);

    public Task RemoveMemberAsync(string organization, string userId, CancellationToken cancel = default) =>
        At(HttpMethod.Delete, cancel, null, organization, "members", userId);

    public Task<IReadOnlyList<JsonElement>> InvitationsAsync(string organization, CancellationToken cancel = default) =>
        All(cancel, organization, "invitations");

    /// <summary>Email people a link to join. "skipped" says who it left out, and why.</summary>
    public Task<JsonElement> InviteAsync(string organization, IEnumerable<string> emails, string? role = null, CancellationToken cancel = default) =>
        At(HttpMethod.Post, cancel, new { emails, role }, organization, "invitations");

    public Task RevokeInvitationAsync(string organization, string id, CancellationToken cancel = default) =>
        At(HttpMethod.Delete, cancel, null, organization, "invitations", id);

    public Task<IReadOnlyList<JsonElement>> DomainsAsync(string organization, CancellationToken cancel = default) =>
        All(cancel, organization, "domains");

    /// <summary>Its "record" is what they add to their DNS before VerifyDomainAsync.</summary>
    public Task<JsonElement> AddDomainAsync(string organization, string domain, string? mode = null, string? role = null, CancellationToken cancel = default) =>
        At(HttpMethod.Post, cancel, new { domain, mode, role }, organization, "domains");

    public Task<JsonElement> UpdateDomainAsync(string organization, string id, object changes, CancellationToken cancel = default) =>
        At(HttpMethod.Patch, cancel, changes, organization, "domains", id);

    /// <summary>Look for its DNS record. Throws until it's there.</summary>
    public Task<JsonElement> VerifyDomainAsync(string organization, string id, CancellationToken cancel = default) =>
        At(HttpMethod.Post, cancel, null, organization, "domains", id, "verify");

    public Task RemoveDomainAsync(string organization, string id, CancellationToken cancel = default) =>
        At(HttpMethod.Delete, cancel, null, organization, "domains", id);

    public Task<IReadOnlyList<JsonElement>> TeamsAsync(string organization, CancellationToken cancel = default) =>
        All(cancel, organization, "teams");

    /// <param name="slug">What tokens call it. It never changes.</param>
    public Task<JsonElement> CreateTeamAsync(string organization, string name, string? slug = null, CancellationToken cancel = default) =>
        At(HttpMethod.Post, cancel, new { name, slug }, organization, "teams");

    public Task<JsonElement> RenameTeamAsync(string organization, string id, string name, CancellationToken cancel = default) =>
        At(HttpMethod.Patch, cancel, new { name }, organization, "teams", id);

    public Task DeleteTeamAsync(string organization, string id, CancellationToken cancel = default) =>
        At(HttpMethod.Delete, cancel, null, organization, "teams", id);

    public Task AddToTeamAsync(string organization, string id, string userId, CancellationToken cancel = default) =>
        At(HttpMethod.Put, cancel, null, organization, "teams", id, "members", userId);

    public Task RemoveFromTeamAsync(string organization, string id, string userId, CancellationToken cancel = default) =>
        At(HttpMethod.Delete, cancel, null, organization, "teams", id, "members", userId);
}
