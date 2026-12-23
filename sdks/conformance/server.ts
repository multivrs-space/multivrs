/**
 * A Multivrs to test the language SDKs against. It answers as the real one
 * does, and refuses any request the real one would.
 *
 *     bun sdks/conformance/server.ts        # prints what a test needs, as env lines
 *     bun sdks/conformance/server.ts <cmd>  # runs a test with those set
 */
import { createHash, createHmac } from "node:crypto";

const SECRET_KEY = "sk_test_conformance";
const PROJECT_KEY = "project_conformance";
const API_KEY = "mail_conformance";
const DATABASE_KEY = "mvdb_secret_conformance";
const WEBHOOK_SECRET = `whsec_${Buffer.from("a secret for the webhooks").toString("base64")}`;
const CLIENT_ID = "app_conformance";

const base64Url = (from: string | ArrayBuffer | Uint8Array) =>
  Buffer.from(from as string).toString("base64url");
const pair = () =>
  crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const [ours, theirs] = await Promise.all([pair(), pair()]);

async function token(claims: object = {}, key = ours.privateKey, header: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = [
    { alg: "ES256", kid: "one", typ: "JWT", ...header },
    {
      iss: base,
      aud: CLIENT_ID,
      sub: "user_ada",
      sid: "sess_1",
      iat: now,
      exp: now + 60,
      org: {
        id: "org_1",
        slug: "acme",
        role: "admin",
        permissions: ["invoices:write"],
        teams: ["design"],
      },
      ...claims,
    },
  ]
    .map((part) => base64Url(JSON.stringify(part)))
    .join(".");
  const signature = await crypto.subtle.sign(
    { hash: "SHA-256", name: "ECDSA" },
    key,
    new TextEncoder().encode(body),
  );
  return `${body}.${base64Url(signature)}`;
}

const person = (id: string) => ({
  id,
  email: "ada@example.com",
  name: "Ada",
  username: null,
  banned: false,
  public_metadata: { plan: "pro" },
});
const file = (pathname: string, size = 5) => ({
  contentType: "text/plain",
  pathname,
  size,
  updatedAt: "2026-01-01T00:00:00Z",
  visibility: "private",
});

type Row = Record<string, unknown>;
let rows: Row[] = [];
const documents = new Map<string, Row>();
const uploads = new Map<string, number>();

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}
const refuse = (message: string, status = 400, code = "bad_request") => {
  throw new Refused(status, code, message);
};
const bearer = (request: Request, key: string) => {
  if (request.headers.get("authorization") !== `Bearer ${key}`) {
    refuse("The key is missing or wrong", 401, "unauthorized");
  }
};
const same = (given: unknown, wanted: unknown, what: string) => {
  if (!Bun.deepEquals(given, wanted)) {
    refuse(`${what} was ${JSON.stringify(given)}, not ${JSON.stringify(wanted)}`);
  }
};

const fits = (value: unknown, operator: string, wanted: string): boolean => {
  if (operator === "in") return (JSON.parse(wanted) as string[]).includes(String(value));
  if (operator === "is") return (value == null) === (wanted === "null");
  if (operator === "like" || operator === "ilike") {
    return String(value).toLowerCase().includes(wanted.replaceAll("%", "").toLowerCase());
  }
  const [a, b] = typeof value === "number" ? [value, Number(wanted)] : [String(value), wanted];
  switch (operator) {
    case "eq":
      return a === b;
    case "neq":
      return a !== b;
    case "gt":
      return a > b;
    case "gte":
      return a >= b;
    case "lt":
      return a < b;
    case "lte":
      return a <= b;
  }
  return refuse(`No operator ${operator}`) as never;
};

/** Questions with more to them: only that they were asked as they should be. */
function report(query: URLSearchParams) {
  const read = (name: string) => query.getAll(name).map((one) => JSON.parse(one));
  if (query.has("totals")) {
    const { by, count, ...rest } = read("totals")[0];
    const asked = Object.entries(rest).filter(([, columns]) => (columns as unknown[])?.length);
    same([by, count, Object.fromEntries(asked)], [["status"], true, { sum: ["total"] }], "totals");
    return { data: [{ count: 2, status: "open", sum: { total: 9.5 } }] };
  }
  if (query.has("near")) {
    same(read("near")[0], ["looks", [1, 0.5]], "near");
    return { data: [{ id: 2 }] };
  }
  // However a language spaces its JSON.
  const any = read("any").map((tests) => tests.map((one: string) => one.replace(", ", ",")));
  same(any, [["status.eq.open", 'id.in.["1","2"]', "paid.is.null"]], "any");
  same(read("search"), [["red shoe", ["title", "text"]]], "search");
  const lines = read("with")
    .flat()
    .map(({ query, ...one }) => ({
      by: one.by ?? null,
      called: one.called ?? null,
      many: one.many ?? false,
      query: [...new URLSearchParams(query ?? "")].sort().map((step) => step.join("=")),
      table: one.table,
    }));
  const plain = { by: null, called: null, many: false, query: [] };
  same(
    lines,
    [
      { ...plain, table: "customers" },
      {
        ...plain,
        by: "report_id",
        called: "lines",
        query: ["filter=price.gt.5", "limit=2", "order=price.desc"],
        table: "line items",
      },
    ],
    "with",
  );
  return { data: [{ customers: { name: "Ada" }, id: 1, lines: [{ title: "Shoe" }] }] };
}

function table(request: Request, url: URL, body: any) {
  const query = url.searchParams;
  const filters = query.getAll("filter").map((one) => {
    const [, column = "", operator = "", value = ""] = /^([^.]+)\.([^.]+)\.(.*)$/s.exec(one) ?? [];
    return { column, operator, value };
  });
  const matching = rows.filter((row) =>
    filters.every(({ column, operator, value }) => fits(row[column], operator, value)),
  );
  switch (request.method) {
    case "GET": {
      const [column = "id", direction] =
        (query.get("order") ?? "id.asc").split(",")[0]?.split(".") ?? [];
      const sorted = matching.toSorted(
        (a, b) =>
          ((a[column] as number) > (b[column] as number) ? 1 : -1) *
          (direction === "desc" ? -1 : 1),
      );
      const from = Number(query.get("offset") ?? 0);
      const names = query.get("select")?.split(",");
      return {
        ...(query.get("count") === "true" && { count: matching.length }),
        data: sorted
          .slice(from, from + Number(query.get("limit") ?? 1000))
          .map((row) => (names ? Object.fromEntries(names.map((name) => [name, row[name]])) : row)),
      };
    }
    case "POST": {
      const added = (Array.isArray(body) ? body : [body]) as Row[];
      const by = query.get("on_conflict")?.split(",");
      const saved = added.map((row) => {
        const there = by && rows.find((one) => by.every((name) => one[name] === row[name]));
        if (there) return Object.assign(there, row);
        const made = { id: rows.length + 1, ...row };
        rows.push(made);
        return made;
      });
      return { count: saved.length, ...(query.has("select") && { data: saved }) };
    }
    case "PATCH":
      if (!filters.length) refuse("Say which rows");
      for (const row of matching) Object.assign(row, body);
      return { count: matching.length };
    case "DELETE":
      if (!filters.length) refuse("Say which rows");
      rows = rows.filter((row) => !matching.includes(row));
      return { count: matching.length };
  }
}

const saved = (key: string, body: Row, version = 1) => {
  const made = {
    ...body,
    _createdAt: "2026-01-01T00:00:00Z",
    _id: key.slice(key.indexOf("/") + 1),
    _updatedAt: "2026-01-01T00:00:00Z",
    _version: version,
  };
  documents.set(key, made);
  return made;
};

function document(request: Request, url: URL, [name = "", id]: string[], body: any): object {
  if (name === "~batch") {
    for (const one of body as Row[]) {
      if (one.do !== "create" && one.do !== "delete")
        refuse("The test only knows create and delete");
      if (one.do === "create") saved(`${one.collection}/${documents.size + 1}`, one.data as Row);
      else documents.delete(`${one.collection}/${one.id}`);
    }
    return { data: null };
  }
  const query = url.searchParams;
  if (id === undefined) {
    if (request.method === "POST") {
      const { _id = `d${documents.size + 1}`, ...rest } = body as Row;
      return { data: saved(`${name}/${_id}`, rest) };
    }
    const filters = query
      .getAll("filter")
      .map((one) => JSON.parse(one) as [string, string, unknown]);
    const near = query.get("near");
    if (near) same(JSON.parse(near), ["vector", [1, 0.5]], "near");
    const found = [...documents]
      .filter(([key]) => key.startsWith(`${name}/`))
      .map(([, one]) => one)
      .filter((one) =>
        filters.every(([field, operator, value]) =>
          operator === "contains"
            ? (one[field] as unknown[])?.includes(value)
            : fits(one[field], operator, operator === "in" ? JSON.stringify(value) : String(value)),
        ),
      )
      .filter(
        (one) => !query.has("search") || JSON.stringify(one).includes(query.get("search") ?? ""),
      )
      .toSorted((a, b) => (String(a._id) > String(b._id) ? 1 : -1))
      .filter((one) => String(one._id) > (query.get("after") ?? ""));
    const limit = Number(query.get("limit") ?? 100);
    return {
      data: found.slice(0, limit),
      next: found.length > limit ? found[limit - 1]?._id : null,
    };
  }
  const key = `${name}/${id}`;
  const there = documents.get(key);
  const version = query.get("version");
  if (version && Number(version) !== there?._version) {
    refuse("Somebody changed it first", 409, "conflict");
  }
  if (request.method === "PUT") return { data: saved(key, body, Number(there?._version ?? 0) + 1) };
  if (!there) return refuse("There's no such document", 404, "not_found") as never;
  if (request.method === "GET") return { data: there };
  if (request.method === "DELETE") {
    documents.delete(key);
    return { data: null };
  }
  const next: Row = { ...there, ...body.set };
  for (const [field, by] of Object.entries(body.increment ?? {})) {
    next[field] = Number(next[field] ?? 0) + Number(by);
  }
  for (const [field, one] of Object.entries(body.push ?? {})) {
    next[field] = [...((next[field] as unknown[]) ?? []), one];
  }
  for (const field of body.remove ?? []) delete next[field];
  return { data: saved(key, next, Number(there._version) + 1) };
}

async function data(request: Request, url: URL, path: string[], body: unknown) {
  if (request.headers.get("x-api-key") !== DATABASE_KEY) refuse("Wrong key", 401, "unauthorized");
  const signedIn = request.headers.has("authorization");
  if (path[0] === "documents") return document(request, url, path.slice(1), body);
  if (path[0] === "functions") {
    if (path[1] === "messages.fail") {
      throw new Refused(400, "app", "You already voted", { votes: 1 });
    }
    return { data: { args: body, function: path[1], signedIn } };
  }
  if (path[0] === "reports") return report(url.searchParams);
  return table(request, url, body);
}

async function auth(request: Request, url: URL, path: string[], body: any) {
  if (path[0] === "users") {
    if (path[1] === "import")
      return { created: [{ external_id: null, id: "user_new", index: 0 }], skipped: [] };
    if (path[1] === "user_missing") refuse("No such user", 404, "not_found");
    if (path[2] === "act-as") {
      same(body, { actor: "support@acme.com", session_minutes: 30 }, "act-as");
      return { token: "act", url: `${base}/act` };
    }
    if (path[2] === "sign-in-tokens") return { token: "in", url: `${base}/in` };
    if (path[2] === "sessions") return { data: [{ id: "sess_1", user_id: path[1] }] };
    if (path[2] === "organizations")
      return { data: [{ id: "org_1", role: "admin", slug: "acme" }] };
    if (request.method === "DELETE") return null;
    if (request.method === "PATCH") return { ...person(path[1] ?? ""), ...body };
    if (path[1]) return { ...person(path[1]), identities: [] };
    if (url.searchParams.has("email"))
      same(url.searchParams.get("email"), "ada@example.com", "email");
    return { data: [person("user_ada")], total: 1 };
  }
  if (path[0] === "sessions") {
    return request.method === "POST" ? null : { id: path[1], user_id: "user_ada" };
  }
  const org = { id: "org_1", members: 1, name: "Acme", slug: "acme" };
  if (path[0] !== "organizations") return refuse("Nothing there", 404, "not_found");
  if (!path[1]) return request.method === "POST" ? { ...org, ...body } : { data: [org], total: 1 };
  if (!path[2]) {
    return request.method === "DELETE"
      ? null
      : request.method === "PATCH"
        ? { ...org, ...body }
        : org;
  }
  switch (`${request.method} ${path[2]}${path[3] ? "/one" : ""}${path[4] ? `/${path[4]}` : ""}`) {
    case "GET members":
      return { data: [{ role: "admin", teams: [], user_id: "user_ada" }], total: 1 };
    case "POST members":
      same(body.user_id, "user_ada", "user_id");
      return null;
    case "PATCH members/one":
      same(body, { role: "member" }, "role");
      return null;
    case "GET invitations":
      return { data: [{ email: "bo@acme.com", id: "inv_1", role: "member" }] };
    case "POST invitations":
      return { invited: body.emails, skipped: [] };
    case "GET domains":
      return { data: [{ domain: "acme.com", id: "dom_1", mode: "join", role: "member" }] };
    case "POST domains":
    case "PATCH domains/one":
    case "POST domains/one/verify":
      return { domain: "acme.com", id: "dom_1", mode: "join", role: "member", ...body };
    case "GET teams":
      return { data: [{ id: "team_1", members: 1, name: "Design", slug: "design" }] };
    case "POST teams":
    case "PATCH teams/one":
      return { id: "team_1", members: 0, slug: "design", ...body };
    case "DELETE members/one":
    case "DELETE invitations/one":
    case "DELETE domains/one":
    case "DELETE teams/one":
    case "PUT teams/one/members":
    case "DELETE teams/one/members":
      return null;
  }
  return refuse(`Nothing at ${request.method} ${url.pathname}`, 404, "not_found");
}

async function oauth(request: Request, path: string) {
  if (path === "userinfo") {
    return { email: "ada@example.com", email_verified: true, name: "Ada", sub: "user_ada" };
  }
  const basic = `Basic ${btoa(`${CLIENT_ID}:${SECRET_KEY}`)}`;
  if (request.headers.get("authorization") !== basic) refuse("Not your app", 401, "invalid_client");
  const form = new URLSearchParams(await request.text());
  if (path === "revoke") return form.get("token") ? {} : refuse("Which token?");
  if (form.get("grant_type") === "authorization_code") {
    // The challenge the test made travels as the code, so it can be checked.
    const made = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    same(form.get("code"), made, "code_verifier");
    same(form.get("redirect_uri"), "https://app.test/callback", "redirect_uri");
  } else same(form.get("refresh_token"), "refresh_1", "refresh_token");
  return { access_token: await token(), expires_in: 60, refresh_token: "refresh_2" };
}

async function platform(request: Request, path: string, body: any) {
  if (path === "mail/send") {
    bearer(request, API_KEY);
    same(body.to, ["bo@example.com"], "to");
    return { data: { id: "mail_1", status: "queued" } };
  }
  bearer(request, PROJECT_KEY);
  if (path === "realtime/token") {
    return {
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      token: JSON.stringify(body),
      url: base.replace("http", "ws"),
    };
  }
  switch (`${request.method} ${path}`) {
    case "GET storage/files":
      return { cursor: null, files: [...uploads].map(([name, size]) => file(name, size)) };
    case "POST storage/files":
      if (typeof body.size !== "number") refuse("Say how big it is");
      return {
        expiresIn: 60,
        headers: { "x-agreed": "yes" },
        uploadUrl: encodeURI(`${base}/upload/${body.pathname}`),
      };
    case "POST storage/files/complete":
      if (!uploads.has(body.pathname)) refuse("That file never came", 404);
      return file(body.pathname, uploads.get(body.pathname));
    case "POST storage/files/url":
      return { expiresAt: null, url: `${base}/files/${body.pathname}` };
    case "DELETE storage/files": {
      const gone = (body.pathnames as string[]).filter((one) => uploads.delete(one));
      return { deleted: gone.length };
    }
  }
  return refuse("Nothing there", 404);
}

const server = Bun.serve({
  hostname: "0.0.0.0",
  port: Number(process.env.PORT ?? 0),
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    try {
      if (url.pathname === "/.well-known/jwks.json") {
        return Response.json({
          keys: [{ ...(await crypto.subtle.exportKey("jwk", ours.publicKey)), kid: "one" }],
        });
      }
      if (path[0] === "upload") {
        if (request.headers.get("x-agreed") !== "yes") refuse("Send the agreed headers", 403);
        uploads.set(path.slice(1).join("/"), (await request.arrayBuffer()).byteLength);
        return new Response();
      }
      if (path[0] === "oauth") return Response.json(await oauth(request, path[1] ?? ""));
      const text = await request.text();
      const body = text ? JSON.parse(text) : undefined;
      if (path[0] === "publish") {
        return Response.json({ delivered: body.messages.length });
      }
      if (path[0] === "api")
        return Response.json(await platform(request, path.slice(2).join("/"), body));
      if (request.headers.has("x-api-key")) {
        return Response.json(await data(request, url, path.slice(1), body));
      }
      bearer(request, SECRET_KEY);
      const answer = await auth(request, url, path.slice(1), body);
      return answer === null ? new Response(null, { status: 204 }) : Response.json(answer);
    } catch (error) {
      const { code = "internal", data: more, message, status = 500 } = error as Refused;
      return Response.json({ error: { code, data: more, message } }, { status });
    }
  },
});
/** Containers reach this machine by another name. */
const base = `http://${process.env.CONFORMANCE_HOST ?? "127.0.0.1"}:${server.port}`;

const now = Math.floor(Date.now() / 1000);
const event = JSON.stringify({
  data: person("user_ada"),
  timestamp: "2026-01-01T00:00:00Z",
  type: "user.created",
});
const sign = (at: number) =>
  `v1,${createHmac("sha256", "a secret for the webhooks").update(`evt_1.${at}.${event}`).digest("base64")}`;

const env = {
  MULTIVRS_API_KEY: API_KEY,
  MULTIVRS_API_URL: base,
  MULTIVRS_AUTH_CLIENT_ID: CLIENT_ID,
  MULTIVRS_AUTH_ISSUER: base,
  MULTIVRS_AUTH_SECRET_KEY: SECRET_KEY,
  MULTIVRS_DATABASE_API_URL: base,
  MULTIVRS_DATABASE_SECRET_KEY: DATABASE_KEY,
  MULTIVRS_PROJECT_KEY: PROJECT_KEY,
  TEST_TOKEN: await token({ exp: now + 3600 }),
  // Each of these has to be refused.
  TEST_TOKEN_EXPIRED: await token({ exp: now - 30 }),
  TEST_TOKEN_FORGED: await token({}, theirs.privateKey),
  TEST_TOKEN_OTHER_APP: await token({ aud: "app_other" }),
  TEST_TOKEN_OTHER_ISSUER: await token({ iss: "https://elsewhere.test" }),
  TEST_TOKEN_UNSIGNED: `${(await token({}, ours.privateKey, { alg: "none" })).split(".").slice(0, 2).join(".")}.`,
  TEST_WEBHOOK_BODY: event,
  TEST_WEBHOOK_ID: "evt_1",
  TEST_WEBHOOK_OLD_SIGNATURE: sign(now - 900),
  TEST_WEBHOOK_OLD_TIMESTAMP: String(now - 900),
  TEST_WEBHOOK_SECRET: WEBHOOK_SECRET,
  // The first is from a secret that was replaced.
  TEST_WEBHOOK_SIGNATURE: `v1,${btoa("not this one")} ${sign(now)}`,
  TEST_WEBHOOK_TIMESTAMP: String(now),
};

const command = process.argv.slice(2);
if (command.length) {
  const passed = command.flatMap((one) =>
    // `docker run` needs each name said.
    one === "--env-names" ? Object.keys(env).flatMap((name) => ["-e", name]) : [one],
  );
  const run = Bun.spawn(passed, {
    env: { ...process.env, ...env },
    stderr: "inherit",
    stdin: "inherit",
    stdout: "inherit",
  });
  process.exit(await run.exited);
}
for (const [name, value] of Object.entries(env)) console.log(`${name}=${value}`);
