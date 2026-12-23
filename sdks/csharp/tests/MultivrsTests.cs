using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Multivrs;
using Multivrs.AspNetCore;
using Xunit;

/// <summary>Run with: sdks/test.sh csharp</summary>
public class MultivrsTests
{
    private const string Back = "https://app.test/callback";
    private readonly MultivrsClient _multivrs = new();

    private sealed record Row(long? Id, string? Note, bool? Paid);

    private sealed record Note(string Text, string[]? Tags = null, int Views = 0);

    private static string Env(string name) =>
        Environment.GetEnvironmentVariable($"TEST_{name}") ?? throw new InvalidOperationException("Run this with sdks/test.sh");

    private static async Task<MultivrsException> Refused(string code, Func<Task> run)
    {
        var error = await Assert.ThrowsAsync<MultivrsException>(run);
        if (code != "")
        {
            Assert.Equal(code, error.Code);
        }
        return error;
    }

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);

    [Fact]
    public async Task Tokens()
    {
        var auth = _multivrs.Auth;
        var claims = await auth.VerifyAsync(Env("TOKEN"));
        Assert.Equal(("user_ada", "sess_1"), (claims.UserId, claims.SessionId));
        Assert.True(claims.Allows(role: "admin", permission: "invoices:write", team: "design"));
        Assert.False(claims.Allows(permission: "invoices:delete"));
        foreach (var name in new[] { "FORGED", "OTHER_APP", "OTHER_ISSUER", "UNSIGNED" })
        {
            await Refused("invalid_token", () => auth.VerifyAsync(Env($"TOKEN_{name}")));
        }
        foreach (var text in new[] { "", "a.b", "a.b.c", "W10.W10.W10", "...." })
        {
            await Refused("invalid_token", () => auth.VerifyAsync(text));
        }
        await Refused("token_expired", () => auth.VerifyAsync(Env("TOKEN_EXPIRED")));
        Assert.Null(await auth.FromHeaderAsync(null));
        Assert.Null(await auth.FromHeaderAsync("Bearer nope"));
        Assert.Equal("user_ada", (await auth.FromHeaderAsync($"bearer {Env("TOKEN")}"))?.UserId);
    }

    [Fact]
    public async Task SigningIn()
    {
        var auth = _multivrs.Auth;
        var asked = auth.SignIn(Back, new() { Provider = "google" });
        var made = Convert.ToBase64String(SHA256.HashData(Encoding.ASCII.GetBytes(asked.CodeVerifier)));
        var challenge = made.TrimEnd('=').Replace('+', '-').Replace('/', '_');
        Assert.Contains($"code_challenge={challenge}", asked.Url);
        Assert.Contains("provider=google", asked.Url);
        var tokens = await auth.ExchangeCodeAsync(challenge, asked.CodeVerifier, Back);
        Assert.Equal("user_ada", (await auth.VerifyAsync(tokens.AccessToken)).UserId);
        Assert.Equal("refresh_2", (await auth.RefreshAsync("refresh_1")).RefreshToken);
        await Refused("", () => auth.RefreshAsync("refresh_0"));
        await auth.SignOutAsync("refresh_2");
        Assert.Equal("ada@example.com", (await auth.ProfileAsync("x")).GetProperty("email").GetString());
    }

    [Fact]
    public async Task Users()
    {
        var users = _multivrs.Auth.Users;
        Assert.Equal("user_ada", (await users.ListAsync(email: "ada@example.com")).Data[0].Id);
        Assert.Equal("pro", (await users.GetAsync("user_ada")).PublicMetadata?.GetProperty("plan").GetString());
        Assert.Equal("Ada L", (await users.UpdateAsync("user_ada", new() { Name = "Ada L" })).Name);
        Assert.Equal("act", (await users.ActAsAsync("user_ada", "support@acme.com", sessionMinutes: 30)).Token);
        Assert.Equal("in", (await users.CreateSignInTokenAsync("user_ada")).Token);
        Assert.Equal("sess_1", (await users.SessionsAsync("user_ada"))[0].GetProperty("id").GetString());
        Assert.Equal("acme", (await users.OrganizationsAsync("user_ada"))[0].GetProperty("slug").GetString());
        Assert.Equal(100, (await users.ImportAsync(Enumerable.Repeat(new { email = "a@example.com" }, 150))).Created[1].Index);
        await users.DeleteAsync("user_ada");
        Assert.Equal(404, (await Refused("not_found", () => users.GetAsync("user_missing"))).Status);
        Assert.Equal("user_ada", (await _multivrs.Auth.SessionAsync("sess_1")).GetProperty("user_id").GetString());
        await _multivrs.Auth.RevokeSessionAsync("sess_1");
    }

    [Fact]
    public async Task Organizations()
    {
        var orgs = _multivrs.Auth.Organizations;
        static string? Said(JsonElement from, string name) => from.GetProperty(name).GetString();
        Assert.Equal("acme", Said(await orgs.CreateAsync("Acme", createdBy: "user_ada"), "slug"));
        Assert.Equal(1, (await orgs.ListAsync()).Total);
        Assert.Equal("org_1", Said(await orgs.GetAsync("acme"), "id"));
        Assert.Equal("Acme 2", Said(await orgs.UpdateAsync("acme", new { Name = "Acme 2" }), "name"));
        await orgs.AddMemberAsync("acme", "user_ada", "admin");
        await orgs.SetRoleAsync("acme", "user_ada", "member");
        Assert.Equal("user_ada", Said((await orgs.MembersAsync("acme")).Data[0], "user_id"));
        await orgs.RemoveMemberAsync("acme", "user_ada");
        Assert.Equal("bo@acme.com", (await orgs.InviteAsync("acme", ["bo@acme.com"])).GetProperty("invited")[0].GetString());
        Assert.Equal("inv_1", Said((await orgs.InvitationsAsync("acme"))[0], "id"));
        await orgs.RevokeInvitationAsync("acme", "inv_1");
        Assert.Equal("dom_1", Said(await orgs.AddDomainAsync("acme", "acme.com"), "id"));
        Assert.Equal("acme.com", Said(await orgs.VerifyDomainAsync("acme", "dom_1"), "domain"));
        Assert.Equal("suggest", Said(await orgs.UpdateDomainAsync("acme", "dom_1", new { Mode = "suggest" }), "mode"));
        Assert.Single(await orgs.DomainsAsync("acme"));
        await orgs.RemoveDomainAsync("acme", "dom_1");
        Assert.Equal("team_1", Said(await orgs.CreateTeamAsync("acme", "Design"), "id"));
        Assert.Equal("Art", Said(await orgs.RenameTeamAsync("acme", "team_1", "Art"), "name"));
        await orgs.AddToTeamAsync("acme", "team_1", "user_ada");
        await orgs.RemoveFromTeamAsync("acme", "team_1", "user_ada");
        Assert.Equal("design", Said((await orgs.TeamsAsync("acme"))[0], "slug"));
        await orgs.DeleteTeamAsync("acme", "team_1");
        await orgs.DeleteAsync("acme");
    }

    [Fact]
    public async Task Tables()
    {
        var orders = _multivrs.Data.Table("orders");
        Assert.Equal(1, (await orders.CreateAsync<Row>(new { note = "a.b,c", paid = true })).Id);
        Assert.Equal(2, await orders.InsertAsync(new object[] { new { note = "two", paid = false }, new { note = "three" } }));
        Assert.Equal(1, (await orders.Where("note", "eq", "a.b,c").RowsAsync<Row>())[0].Id);
        Assert.Equal(1, await orders.Where("paid", "eq", true).CountAsync());
        Assert.Equal("three", (await orders.WhereNull("paid").FirstAsync<Row>())?.Note);
        var some = await orders.WhereIn("id", [1, 3]).OrderBy("id", Order.Desc).Select("id").RowsAsync<Row>();
        Assert.Equal([new Row(3, null, null), new Row(1, null, null)], some);
        Assert.Equal("two", (await orders.OrderBy("id").Offset(1).FirstAsync<Row>())?.Note);
        Assert.Equal(1, await orders.UpsertAsync(new { id = 2, note = "2" }, ["id"]));
        Assert.Equal(1, await orders.Where("id", "eq", 2).UpdateAsync(new { note = "changed" }));
        await Refused("bad_request", () => orders.DeleteAsync());
        Assert.Equal(3, await orders.Where("id", "gt", 0).DeleteAsync());
        Assert.Null(await orders.FirstAsync<Row>());
    }

    private sealed record Line(string Title);
    private sealed record Customer(string Name);
    private sealed record Report(long Id, Customer? Customers, Line[]? Lines);
    private sealed record Total(string Status, long Count, Dictionary<string, double> Sum);

    [Fact]
    public async Task MoreOfTables()
    {
        var data = _multivrs.Data;
        var reports = data.Table("reports");
        var lines = data.Table("line items").Where("price", "gt", 5).OrderBy("price", Order.Desc).Limit(2);
        var found = await reports
            .WhereAny(("status", "eq", "open"), ("id", "in", new[] { 1, 2 }), ("paid", "is", null))
            .Search("red shoe", "title", "text")
            .With("customers")
            .With(lines, @as: "lines", by: "report_id")
            .FirstAsync<Report>();
        Assert.Equal(("Ada", "Shoe"), (found?.Customers?.Name, found?.Lines?[0].Title));
        Assert.Equal(2, (await reports.Near("looks", 1, 0.5f).FirstAsync<Report>())?.Id);
        Assert.Equal(9.5, (await reports.TotalsAsync<Total>(by: ["status"], count: true, sum: ["total"]))[0].Sum["total"]);
    }

    [Fact]
    public async Task Documents()
    {
        var notes = _multivrs.Data.Documents<Note>("notes");
        var first = await notes.CreateAsync(new { _id = "a/1", text = "Hello", tags = new[] { "x" }, views = 1 });
        Assert.Equal(1, first.Version);
        var changed = await notes.UpdateAsync("a/1", new() { Set = { ["text"] = "Hi" }, Increment = { ["views"] = 2 }, Push = { ["tags"] = "y" } });
        Assert.Equal(("Hi", 3, 2), (changed.Body.Text, changed.Body.Views, changed.Body.Tags?.Length));
        await Refused("conflict", () => notes.SetAsync("a/1", new("Mine"), version: 1));
        await notes.SetAsync("b", new("Second"));
        await notes.SetAsync("c", new("Third"));
        Assert.Equal("a/1", (await notes.Where("tags", "contains", "y").ListAsync())[0].Id);
        Assert.Equal(2, (await notes.Where("_id", "in", new[] { "b", "c" }).ListAsync()).Count);
        Assert.NotNull((await notes.Limit(2).PageAsync()).Next);
        var all = new List<string>();
        await foreach (var note in notes.Limit(1).EachAsync())
        {
            all.Add(note.Id);
        }
        Assert.Equal(["a/1", "b", "c"], all);
        Assert.Equal("b", (await notes.Search("Second").Near("vector", [1, 0.5f]).FirstAsync())?.Id);
        await _multivrs.Data.BatchAsync([
            new { @do = "create", collection = "logs", data = new { text = "x" } },
            new { @do = "delete", collection = "notes", id = "c" },
        ]);
        await notes.DeleteAsync("b");
        await Refused("not_found", () => notes.GetAsync("b"));
    }

    [Fact]
    public async Task Functions()
    {
        var data = _multivrs.Data;
        var said = await data.RunAsync<JsonElement>("messages.send", new { room = "1" });
        Assert.Equal("1", said.GetProperty("args").GetProperty("room").GetString());
        Assert.False(said.GetProperty("signedIn").GetBoolean());
        Assert.True((await data.AsUser("token").RunAsync<JsonElement>("messages.list")).GetProperty("signedIn").GetBoolean());
        var failed = await Refused("app", () => data.RunAsync<JsonElement>("messages.fail"));
        Assert.Equal(("You already voted", 1), (failed.Message, failed.Details?.GetProperty("votes").GetInt32()));
    }

    [Fact]
    public async Task Storage()
    {
        var storage = _multivrs.Storage;
        Assert.Equal(5, (await storage.PutAsync("notes/a b.txt", "hello"u8.ToArray(), "text/plain")).Size);
        Assert.Equal("notes/a b.txt", (await storage.ListAsync("notes/")).Files[0].Pathname);
        Assert.EndsWith("a b.txt", await storage.UrlAsync("notes/a b.txt", 60));
        Task<AllowedUpload> Allow(UploadRequest asked) =>
            asked.Size > 10 ? throw MultivrsException.Refuse("Too big") : Task.FromResult(new AllowedUpload("avatars/ada.png"));
        var begun = Json(await storage.HandleUploadAsync(Json(new { pathname = "../me", size = 5 }), Allow));
        Assert.EndsWith("/avatars/ada.png", begun.GetProperty("uploadUrl").GetString());
        await Refused("forbidden", () => storage.HandleUploadAsync(Json(new { size = 50 }), Allow));
        var ticket = begun.GetProperty("ticket").GetString();
        Assert.Equal(404, (await Refused("", () => storage.HandleUploadAsync(Json(new { ticket }), Allow))).Status);
        await Refused("forbidden", () => storage.HandleUploadAsync(Json(new { ticket = $"x{ticket}" }), Allow));
        Assert.Equal(1, await storage.DeleteAsync(["notes/a b.txt", "nothing"]));
    }

    [Fact]
    public async Task RealtimeAndMail()
    {
        var pass = await _multivrs.Realtime.CreatePassAsync(user: "ada", listen: ["room:1"]);
        Assert.Equal("""{"user":"ada","listen":["room:1"],"send":[]}""", pass.Token);
        Assert.Equal(1, await _multivrs.Realtime.SendAsync("room:1", "hello", new { n = 1 }));
        var sent = await _multivrs.Mail.SendAsync(new() { From = "a@example.com", To = ["bo@example.com"], Subject = "Hi", Text = "Hi" });
        Assert.Equal("mail_1", sent.Id);
    }

    [Fact]
    public async Task SignedWebhooks()
    {
        var good = new Dictionary<string, string>
        {
            ["webhook-id"] = Env("WEBHOOK_ID"),
            ["webhook-timestamp"] = Env("WEBHOOK_TIMESTAMP"),
            ["webhook-signature"] = Env("WEBHOOK_SIGNATURE"),
        };
        var old = new Dictionary<string, string>(good)
        {
            ["webhook-timestamp"] = Env("WEBHOOK_OLD_TIMESTAMP"),
            ["webhook-signature"] = Env("WEBHOOK_OLD_SIGNATURE"),
        };
        var body = Env("WEBHOOK_BODY");
        static WebhookEvent Check(Dictionary<string, string> headers, string body) =>
            Webhooks.Verify(headers.GetValueOrDefault, Encoding.UTF8.GetBytes(body), Env("WEBHOOK_SECRET"));
        var @event = Check(good, body);
        Assert.Equal(("user.created", "evt_1"), (@event.Type, @event.Id));
        foreach (var (headers, text) in new[] { (good, $"{body} "), (old, body), (new(), body) })
        {
            await Refused("invalid_webhook", () => Task.FromResult(Check(headers, text)));
        }
    }

    [Fact]
    public async Task WithAspNetCore()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddMultivrs();
        await using var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        app.MapGet("/", (HttpContext context) => context.SignedIn()!.UserId).RequireAuthorization(policy => policy.RequireRole("admin"));
        await app.StartAsync();
        using var http = new HttpClient { BaseAddress = new Uri(app.Urls.First()) };
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync("/")).StatusCode);
        http.DefaultRequestHeaders.Authorization = new("Bearer", Env("TOKEN"));
        Assert.Equal("user_ada", await http.GetStringAsync("/"));
    }
}
