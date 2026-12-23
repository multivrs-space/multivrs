using System.Collections.Immutable;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Runtime.CompilerServices;
using System.Text.Json;

namespace Multivrs;

public enum Order
{
    Asc,
    Desc,
}

/// <summary>Your database: tables, documents and your functions.</summary>
public sealed class Data
{
    private readonly Link _link;
    private readonly string _url;
    private readonly string _key;
    private readonly string? _token;

    internal Data(Link link, string url, string key, string? token) =>
        (_link, _url, _key, _token) = (link, url.TrimEnd('/'), key, token);

    /// <summary>The same database as the person whose access token this is, under your access rules.</summary>
    public Data AsUser(string token) => new(_link, _url, _key, token);

    public Table Table(string name) => new(new Asking(this, Link.Path(name)));

    /// <summary>Documents that hold a T.</summary>
    public Collection<T> Documents<T>(string collection) => new(new Asking(this, Link.Path("documents", collection)));

    /// <summary>Run one of your functions: <c>RunAsync&lt;Message&gt;("messages.send", new { room = "1" })</c>.</summary>
    public async Task<T> RunAsync<T>(string function, object? args = null, CancellationToken cancel = default)
    {
        var body = await CallAsync(HttpMethod.Post, Link.Path("functions", function), [], args ?? new { }, cancel).ConfigureAwait(false);
        return Link.As<T>(body.GetProperty("data"), Link.Json);
    }

    /// <summary>
    /// Changes to documents that all happen, or none do. At most 100.
    /// <code>await data.BatchAsync([new { @do = "create", collection = "logs", data = new { text = "Hi" } }]);</code>
    /// </summary>
    public async Task BatchAsync(IReadOnlyCollection<object> changes, CancellationToken cancel = default)
    {
        if (changes.Count > 0)
        {
            await CallAsync(HttpMethod.Post, "documents/~batch", [], changes, cancel).ConfigureAwait(false);
        }
    }

    internal Task<JsonElement> CallAsync(HttpMethod method, string path, IEnumerable<(string, object?)> steps, object? body, CancellationToken cancel)
    {
        var request = new HttpRequestMessage(method, $"{_url}/v1/{path}{Link.Query(steps)}");
        request.Headers.Add("x-api-key", _key);
        if (_token is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
        }
        if (body is not null)
        {
            request.Content = JsonContent.Create(body, body.GetType(), options: Link.Json);
        }
        return _link.SendAsync(request, cancel);
    }
}

/// <summary>A question. Each step gives a new one, so any can be kept and shared.</summary>
internal sealed record Asking(Data Data, string Path)
{
    internal ImmutableList<(string, object?)> Filters { get; init; } = [];
    internal ImmutableList<(string Name, object? Value)> Shape { get; init; } = [];

    internal Asking Filter(string filter, string name = "filter") => this with { Filters = Filters.Add((name, filter)) };

    internal Asking Shaped(string name, object value) =>
        this with { Shape = Shape.RemoveAll(one => one.Name == name).Add((name, value)) };

    internal Task<JsonElement> AskAsync(CancellationToken cancel) =>
        Data.CallAsync(HttpMethod.Get, Path, [.. Filters, .. Shape], null, cancel);
}

/// <summary>A table's rows, or some of them.</summary>
public sealed class Table
{
    private readonly Asking _asking;

    internal Table(Asking asking) => _asking = asking;

    /// <param name="is">eq, neq, gt, gte, lt, lte, like or ilike.</param>
    public Table Where(string column, string @is, object value) => new(_asking.Filter($"{column}.{@is}.{Link.Text(value)}"));

    public Table WhereIn<T>(string column, IEnumerable<T> values) =>
        new(_asking.Filter($"{column}.in.{JsonSerializer.Serialize(values.Select(value => Link.Text(value)))}"));

    public Table WhereNull(string column) => new(_asking.Filter($"{column}.is.null"));

    public Table WhereNotNull(string column) => new(_asking.Filter($"{column}.is.not_null"));

    /// <summary>
    /// Rows for which at least one is so. Null is for an empty column, and a list goes with in:
    /// <code>orders.WhereAny(("status", "eq", "open"), ("id", "in", new[] { 1, 2 }), ("paid", "is", null))</code>
    /// </summary>
    public Table WhereAny(params (string Column, string Is, object? Value)[] tests)
    {
        var texts = tests.Select(test => $"{test.Column}.{test.Is}." + (test.Is, test.Value) switch
        {
            ("in", System.Collections.IEnumerable list) => JsonSerializer.Serialize(list.Cast<object>().Select(Link.Text)),
            (_, null) => "null",
            (_, var value) => Link.Text(value),
        });
        return new(_asking.Filter(JsonSerializer.Serialize(texts), "any"));
    }

    /// <summary>Rows with all these words in these columns, best first. The last may be half typed.</summary>
    public Table Search(string words, params string[] columns) =>
        new(_asking.Filter(JsonSerializer.Serialize(new object[] { words, columns }), "search"));

    /// <summary>Closest first to this vector, by a column that holds vectors.</summary>
    public Table Near(string column, params float[] vector) =>
        new(_asking.Shaped("near", JsonSerializer.Serialize(new object[] { column, vector })));

    /// <summary>Each row with those of another table that a foreign key joins to it.</summary>
    public Table With(string other) => With(_asking.Data.Table(other));

    /// <summary>The same, for only some of its rows or columns.</summary>
    /// <param name="as">What to call it in each row; its own name without it.</param>
    /// <param name="by">The foreign key's column, where there are several.</param>
    /// <param name="many">For a table that points at itself: the rows that point at this one.</param>
    public Table With(Table other, string? @as = null, string? by = null, bool many = false)
    {
        var inner = other._asking;
        var one = JsonSerializer.Serialize(new
        {
            table = Uri.UnescapeDataString(inner.Path),
            called = @as,
            by,
            many,
            query = Link.Query([.. inner.Filters, .. inner.Shape]).TrimStart('?'),
        });
        // Already a list, so this goes on its end.
        var all = _asking.Shape.Find(step => step.Name == "with").Value is string before ? $"{before[..^1]},{one}]" : $"[{one}]";
        return new(_asking.Shaped("with", all));
    }

    /// <summary>Numbers about the rows, one answer for each different <paramref name="by"/>.</summary>
    public async Task<IReadOnlyList<T>> TotalsAsync<T>(
        string[]? by = null, bool count = false, string[]? sum = null, string[]? average = null,
        string[]? least = null, string[]? most = null, CancellationToken cancel = default)
    {
        var what = JsonSerializer.Serialize(new
        {
            by = by ?? [], count, sum = sum ?? [], average = average ?? [], least = least ?? [], most = most ?? [],
        });
        var body = await _asking.Data.CallAsync(HttpMethod.Get, _asking.Path, [.. _asking.Filters, ("totals", what)], null, cancel).ConfigureAwait(false);
        return Link.As<List<T>>(body.GetProperty("data"), Link.Json);
    }

    /// <summary>Again for a second column, for rows where the first is the same.</summary>
    public Table OrderBy(string column, Order order = Order.Asc)
    {
        var before = _asking.Shape.Find(one => one.Name == "order").Value;
        var one = $"{column}.{order.ToString().ToLowerInvariant()}";
        return new(_asking.Shaped("order", before is null ? one : $"{before},{one}"));
    }

    /// <summary>At most 1,000, which is also what you get without it.</summary>
    public Table Limit(int rows) => new(_asking.Shaped("limit", rows));

    public Table Offset(int rows) => new(_asking.Shaped("offset", rows));

    /// <summary>Only these columns.</summary>
    public Table Select(params string[] columns) => new(_asking.Shaped("select", string.Join(',', columns)));

    public async Task<IReadOnlyList<T>> RowsAsync<T>(CancellationToken cancel = default) =>
        Link.As<List<T>>((await _asking.AskAsync(cancel).ConfigureAwait(false)).GetProperty("data"), Link.Json);

    /// <summary>The first one, or nothing.</summary>
    public async Task<T?> FirstAsync<T>(CancellationToken cancel = default) =>
        (await Limit(1).RowsAsync<T>(cancel).ConfigureAwait(false)).FirstOrDefault();

    public Task<long> CountAsync(CancellationToken cancel = default) =>
        CountedAsync(HttpMethod.Get, [.. _asking.Filters, ("limit", 0), ("count", true)], null, cancel);

    /// <summary>Change the rows. Needs a Where. Returns how many changed.</summary>
    public Task<long> UpdateAsync(object changes, CancellationToken cancel = default) =>
        CountedAsync(HttpMethod.Patch, _asking.Filters, changes, cancel);

    /// <summary>Delete the rows. Needs a Where. Returns how many there were.</summary>
    public Task<long> DeleteAsync(CancellationToken cancel = default) =>
        CountedAsync(HttpMethod.Delete, _asking.Filters, null, cancel);

    /// <summary>Add a row, or a list of them. Returns how many.</summary>
    public Task<long> InsertAsync(object rows, CancellationToken cancel = default) =>
        CountedAsync(HttpMethod.Post, [], rows, cancel);

    /// <summary>Add one row and get it back, with what the database filled in.</summary>
    public async Task<T> CreateAsync<T>(object row, CancellationToken cancel = default)
    {
        var body = await _asking.Data.CallAsync(HttpMethod.Post, _asking.Path, [("select", "*")], row, cancel).ConfigureAwait(false);
        return Link.As<T>(body.GetProperty("data")[0], Link.Json);
    }

    /// <summary>Add rows, or change those already there by these columns.</summary>
    public Task<long> UpsertAsync(object rows, string[] by, CancellationToken cancel = default) =>
        CountedAsync(HttpMethod.Post, [("on_conflict", string.Join(',', by))], rows, cancel);

    private async Task<long> CountedAsync(HttpMethod method, IEnumerable<(string, object?)> steps, object? body, CancellationToken cancel)
    {
        var answer = await _asking.Data.CallAsync(method, _asking.Path, steps, body, cancel).ConfigureAwait(false);
        return answer.GetProperty("count").GetInt64();
    }
}

/// <summary>A document: what you put in it, and what every one has.</summary>
/// <param name="Version">Goes up by one with every change.</param>
/// <param name="Score">How well it matched, when it was searched for.</param>
public sealed record Document<T>(string Id, long Version, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt, double? Score, T Body);

/// <param name="Next">Goes to After, for the next page. Null at the end.</param>
public sealed record DocumentPage<T>(IReadOnlyList<Document<T>> Documents, string? Next);

/// <summary>Made where the document is, so two people's don't undo each other.</summary>
public sealed class Changes
{
    public Dictionary<string, object?> Set { get; init; } = [];
    public Dictionary<string, double> Increment { get; init; } = [];
    /// <summary>Add each to the end of a list.</summary>
    public Dictionary<string, object?> Push { get; init; } = [];
    public List<string> Remove { get; init; } = [];

    internal Dictionary<string, object> All()
    {
        var all = new Dictionary<string, object>();
        if (Set.Count > 0) { all["set"] = Set; }
        if (Increment.Count > 0) { all["increment"] = Increment; }
        if (Push.Count > 0) { all["push"] = Push; }
        if (Remove.Count > 0) { all["remove"] = Remove; }
        return all;
    }
}

/// <summary>A collection's documents, or some of them. A version anywhere means only if the document is still at it, or a "conflict".</summary>
public sealed class Collection<T>
{
    private readonly Asking _asking;

    internal Collection(Asking asking) => _asking = asking;

    /// <param name="is">eq, neq, gt, gte, lt, lte, in or contains.</param>
    /// <param name="field">One inside another is author.name.</param>
    public Collection<T> Where(string field, string @is, object? value) =>
        new(_asking.Filter(JsonSerializer.Serialize(new[] { field, @is, value }, Link.Json)));

    public Collection<T> OrderBy(string field, Order order = Order.Asc) =>
        new(_asking.Shaped("order", $"{field}.{order.ToString().ToLowerInvariant()}"));

    /// <summary>At most 1,000; 100 without it.</summary>
    public Collection<T> Limit(int documents) => new(_asking.Shaped("limit", documents));

    public Collection<T> After(string next) => new(_asking.Shaped("after", next));

    /// <summary>Documents with these words, best first, each with its Score.</summary>
    public Collection<T> Search(string words) => new(_asking.Shaped("search", words));

    /// <summary>Those whose vector is closest, closest first. With Search, both count.</summary>
    public Collection<T> Near(string field, float[] vector) =>
        new(_asking.Shaped("near", JsonSerializer.Serialize(new object[] { field, vector })));

    public async Task<DocumentPage<T>> PageAsync(CancellationToken cancel = default)
    {
        var body = await _asking.AskAsync(cancel).ConfigureAwait(false);
        var documents = body.GetProperty("data").EnumerateArray().Select(Read).ToList();
        return new(documents, body.TryGetProperty("next", out var next) ? next.GetString() : null);
    }

    public async Task<IReadOnlyList<Document<T>>> ListAsync(CancellationToken cancel = default) =>
        (await PageAsync(cancel).ConfigureAwait(false)).Documents;

    /// <summary>The first one, or null.</summary>
    public async Task<Document<T>?> FirstAsync(CancellationToken cancel = default) =>
        (await Limit(1).ListAsync(cancel).ConfigureAwait(false)).FirstOrDefault();

    /// <summary>Every one, a page at a time, however many there are: <c>await foreach</c>.</summary>
    public async IAsyncEnumerable<Document<T>> EachAsync([EnumeratorCancellation] CancellationToken cancel = default)
    {
        for (var query = this; query is not null;)
        {
            var page = await query.PageAsync(cancel).ConfigureAwait(false);
            foreach (var document in page.Documents)
            {
                yield return document;
            }
            query = page.Next is null ? null : query.After(page.Next);
        }
    }

    /// <summary>Throws with the code "not_found" if it isn't there.</summary>
    public Task<Document<T>> GetAsync(string id, CancellationToken cancel = default) =>
        OneAsync(HttpMethod.Get, id, null, null, cancel);

    /// <summary>Add one, with an _id of your own if you like.</summary>
    public async Task<Document<T>> CreateAsync(object body, CancellationToken cancel = default)
    {
        var made = await _asking.Data.CallAsync(HttpMethod.Post, _asking.Path, [], body, cancel).ConfigureAwait(false);
        return Read(made.GetProperty("data"));
    }

    /// <summary>Replace the whole document, or make it if it isn't there.</summary>
    public Task<Document<T>> SetAsync(string id, T body, long? version = null, CancellationToken cancel = default) =>
        OneAsync(HttpMethod.Put, id, body, version, cancel);

    public Task<Document<T>> UpdateAsync(string id, Changes changes, long? version = null, CancellationToken cancel = default) =>
        OneAsync(HttpMethod.Patch, id, changes.All(), version, cancel);

    public Task DeleteAsync(string id, long? version = null, CancellationToken cancel = default) =>
        CallAsync(HttpMethod.Delete, id, null, version, cancel);

    private async Task<Document<T>> OneAsync(HttpMethod method, string id, object? body, long? version, CancellationToken cancel) =>
        Read((await CallAsync(method, id, body, version, cancel).ConfigureAwait(false)).GetProperty("data"));

    private Task<JsonElement> CallAsync(HttpMethod method, string id, object? body, long? version, CancellationToken cancel) =>
        _asking.Data.CallAsync(method, $"{_asking.Path}/{Link.Path(id)}", [("version", version)], body, cancel);

    private static Document<T> Read(JsonElement one) => new(
        one.GetProperty("_id").GetString()!,
        one.GetProperty("_version").GetInt64(),
        one.GetProperty("_createdAt").GetDateTimeOffset(),
        one.GetProperty("_updatedAt").GetDateTimeOffset(),
        one.TryGetProperty("_score", out var score) && score.ValueKind == JsonValueKind.Number ? score.GetDouble() : null,
        Link.As<T>(one, Link.Json));
}
