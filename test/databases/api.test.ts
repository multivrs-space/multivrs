/**
 * The automatic API end to end: the app turns it on and writes the rules,
 * and the real API service answers over HTTP, with real signed-in people.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { runDatabaseQuery } from "../../apps/web/src/lib/databases/postgres-server";
import { createData } from "../../packages/data/src/index";
import { enabled, servers } from "./env";

type Services = typeof import("../../apps/web/src/lib/services/project-database.service");
type Api = typeof import("../../apps/web/src/lib/services/project-database-api.service");

const run = crypto.randomUUID().slice(0, 8);
const server = servers[1] as (typeof servers)[number];
let prisma: typeof import("../../apps/web/src/lib/prisma").prisma;
let services: Services;
let api: Api;
let owner: { id: string; username: string };
let database: string;
let secretKey: string;
let publicKey: string;
let issuer: ReturnType<typeof Bun.serve>;
let control: ReturnType<typeof Bun.serve>;
let service: ReturnType<typeof Bun.spawn>;
let base: string;
let signer: CryptoKeyPair;

const nobody = { who: "nobody" } as const;
const CLOSED = { select: nobody, insert: nobody, update: nobody, delete: nobody };

const base64url = (value: unknown) =>
  Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

async function token(sub: string, claims: Record<string, unknown> = {}, key = signer.privateKey) {
  const body = `${base64url({ alg: "ES256", kid: "one" })}.${base64url({
    iss: issuer.url.origin,
    aud: "my-app",
    exp: Math.floor(Date.now() / 1000) + 60,
    sub,
    ...claims,
  })}`;
  const signature = await crypto.subtle.sign(
    { hash: "SHA-256", name: "ECDSA" },
    key,
    Buffer.from(body),
  );
  return `${body}.${Buffer.from(signature).toString("base64url")}`;
}

async function call(
  method: string,
  path: string,
  { as, body, key = publicKey }: { as?: string; body?: unknown; key?: string } = {},
) {
  const response = await fetch(`${base}/v1/${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      ...(as ? { authorization: `Bearer ${as}` } : {}),
    },
    method,
  });
  const json = (await response.json()) as {
    data?: Record<string, unknown>[];
    count?: number;
    error?: { message: string };
  };
  return { status: response.status, ...json };
}

const sql = async (text: string) =>
  runDatabaseQuery(
    services.loginOf(await prisma.projectDatabase.findUniqueOrThrow({ where: { id: database } })),
    text,
  );

beforeAll(async () => {
  if (!enabled) return;
  process.env.ENVIRONMENT_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.MULTIVRS_DATA_API_URL = "http://data.test";
  ({ prisma } = await import("../../apps/web/src/lib/prisma"));
  services = await import("../../apps/web/src/lib/services/project-database.service");
  api = await import("../../apps/web/src/lib/services/project-database-api.service");
  signer = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", signer.publicKey);
  issuer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: ({ url }) =>
      Response.json(
        url.endsWith("openid-configuration")
          ? { issuer: issuer.url.origin, jwks_uri: `${issuer.url.origin}/keys` }
          : { keys: [{ ...jwk, alg: "ES256", kid: "one", use: "sig" }] },
      ),
  });
  control = Bun.serve({
    port: 0,
    hostname: "localhost",
    async fetch(request) {
      if (request.headers.get("authorization") !== "Bearer control") {
        return new Response(null, { status: 401 });
      }
      const { key } = (await request.json()) as { key: string };
      const found = await api.databaseByApiKey(key);
      return found ? Response.json(found) : new Response(null, { status: 404 });
    },
  });
  const username = `api-${run}`;
  const user = await prisma.user.create({
    data: { email: `${username}@example.test`, name: username, username },
  });
  owner = { id: user.id, username };
  ({ id: database } = await services.createProjectDatabase(user.id, {
    account: username,
    development: false,
    name: "app",
  }));
  const probe = Bun.serve({ fetch: () => new Response(), port: 0 });
  const { port } = probe;
  probe.stop(true);
  base = `http://127.0.0.1:${port}`;
  service = Bun.spawn([process.env.DATABASES_TEST_API_BINARY ?? ""], {
    env: {
      CONTROL_PLANE_TOKEN: "control",
      CONTROL_PLANE_URL: `http://localhost:${control.port}`,
      DATA_API_ALLOW_LOCAL_ISSUERS: "1",
      DATA_API_LISTEN: `127.0.0.1:${port}`,
      RUST_LOG: "warn",
    },
    stderr: "inherit",
    stdout: "inherit",
  });
  for (let tries = 0; tries < 50; tries += 1) {
    if (await fetch(`${base}/healthz`).catch(() => null)) break;
    await Bun.sleep(100);
  }
});

afterAll(async () => {
  if (!enabled) return;
  service?.kill();
  issuer?.stop(true);
  control?.stop(true);
  if (database) await services.deleteProjectDatabase(owner.id, database).catch(() => undefined);
  await prisma.user.delete({ where: { id: owner.id } });
});

describe.if(enabled)(`automatic API on Postgres ${server.version}`, () => {
  test("starts with every table closed", async () => {
    await sql(`
      CREATE TABLE notes (
        id serial PRIMARY KEY, user_id text NOT NULL, body text, kind char(3),
        tags text[] DEFAULT '{}', made timestamptz DEFAULT now(),
        loud text GENERATED ALWAYS AS (upper(body)) STORED
      );
      INSERT INTO notes (user_id, body) VALUES ('ada', 'one'), ('ada', 'two'), ('bob', 'three');`);
    ({ secretKey } = await api.enableDatabaseApi(owner.id, database));
    const shown = await api.getDatabaseApi(owner.id, database);
    publicKey = shown.publicKey ?? "";
    expect(shown).toMatchObject({ enabled: true, tables: [{ name: "notes", open: false }] });
    expect((await call("GET", "notes")).status).toBe(404);
    expect((await call("GET", "pg_roles")).status).toBe(404);
    expect((await call("GET", "notes", { key: "pk_data_wrong" })).status).toBe(401);
    expect((await call("GET", "notes?select=id", { key: secretKey })).data).toHaveLength(3);
    expect(api.enableDatabaseApi(owner.id, database)).rejects.toThrow("already on");
  });

  test("shows people their own rows only", async () => {
    const mine = { who: "owner", column: "user_id" } as const;
    await api.setDatabaseApiRules(owner.id, database, {
      table: "notes",
      open: true,
      rules: { select: mine, insert: mine, update: mine, delete: mine },
    });
    expect((await api.getDatabaseApi(owner.id, database)).tables[0]).toMatchObject({
      open: true,
      otherPolicies: 0,
      rules: { select: mine },
    });

    // Nobody is signed in, and it doesn't yet know whom to trust.
    expect((await call("GET", "notes")).data).toEqual([]);
    const ada = await token("ada");
    expect((await call("GET", "notes", { as: ada })).status).toBe(401);
    await prisma.projectDatabase.update({
      where: { id: database },
      data: { apiAudience: "my-app", apiIssuer: issuer.url.origin },
    });
    // The service keeps what a key opens for half a minute.
    await Bun.sleep(30_500);

    const read = await call("GET", "notes?select=body&order=id.desc&count=true", { as: ada });
    expect(read).toMatchObject({ count: 2, data: [{ body: "two" }, { body: "one" }] });

    const made = await call("POST", "notes?select=*", {
      as: ada,
      body: { body: 'it\'s "new"', kind: "abc", tags: ["a", "b"], user_id: "ada" },
    });
    expect(made.status).toBe(201);
    expect(made.data?.[0]).toMatchObject({
      body: 'it\'s "new"',
      kind: "abc",
      loud: 'IT\'S "NEW"',
      tags: ["a", "b"],
    });
    const asBob = { as: ada, body: { body: "fake", user_id: "bob" } };
    expect((await call("POST", "notes", asBob)).status).toBe(403);
    // Bob's row isn't there for Ada to change or delete, or to give away.
    const bobs = { as: ada, body: { body: "mine now" } };
    expect((await call("PATCH", "notes?filter=user_id.eq.bob", bobs)).count).toBe(0);
    const given = { as: ada, body: { user_id: "bob" } };
    expect((await call("PATCH", "notes?filter=body.eq.one", given)).status).toBe(403);
    expect((await call("DELETE", "notes?filter=user_id.eq.bob", { as: ada })).count).toBe(0);
    expect((await call("DELETE", "notes?filter=body.eq.two", { as: ada })).count).toBe(1);
  });

  test("refuses sign-ins that aren't real", async () => {
    const other = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const unsigned = `${base64url({ alg: "none", kid: "one" })}.${base64url({ sub: "ada" })}.`;
    for (const bad of [
      await token("ada", {}, other.privateKey),
      await token("ada", { exp: 1 }),
      await token("ada", { aud: "another-app" }),
      await token("ada", { iss: "https://elsewhere.test" }),
      unsigned,
      "nonsense",
    ]) {
      expect((await call("GET", "notes", { as: bad })).status).toBe(401);
    }
  });

  test("filters by every kind of value and refuses anything else", async () => {
    const key = secretKey;
    const bodies = async (query: string) =>
      (await call("GET", `notes?select=body&order=id&${query}`, { key })).data?.map((r) => r.body);
    const q = (filter: string) => `filter=${encodeURIComponent(filter)}`;
    expect(await bodies(q("id.gt.1"))).toEqual(["three", 'it\'s "new"']);
    expect(await bodies(q("kind.eq.abc"))).toEqual(['it\'s "new"']);
    expect(await bodies(q('body.in.["one","three"]'))).toEqual(["one", "three"]);
    expect(await bodies(q("body.ilike.%E"))).toEqual(["one", "three"]);
    expect(await bodies(`${q("kind.is.null")}&limit=1&offset=1`)).toEqual(["three"]);
    expect(await bodies(q("body.eq.x' OR true --"))).toEqual([]);
    for (const query of [
      q("id.eq.word"),
      q("nothing.eq.1"),
      q("id.drop.1"),
      "select=id,(select 1)",
      "order=id;drop table notes",
      "table=notes",
    ]) {
      expect((await call("GET", `notes?${query}`, { key })).status).toBe(400);
    }
    expect((await call("DELETE", "notes", { key })).status).toBe(400);
    expect((await call("PATCH", "notes", { body: { body: "all" }, key })).status).toBe(400);
    expect((await call("GET", `${encodeURIComponent('notes"; --')}`, { key })).status).toBe(404);
    expect(
      (await call("POST", "notes", { body: { loud: "X", user_id: "a" }, key })).error?.message,
    ).toContain("worked out by the database");
  });

  test("adds or changes by a key, and many at once", async () => {
    const key = secretKey;
    const rows = [
      { body: "changed", id: 1, user_id: "ada" },
      { body: "added", id: 50, user_id: "cy" },
    ];
    expect((await call("POST", "notes?on_conflict=id", { body: rows, key })).count).toBe(2);
    expect((await call("POST", "notes", { body: rows[0], key })).status).toBe(409);
    const uneven = [{ user_id: "a" }, { body: "b", user_id: "b" }];
    expect((await call("POST", "notes", { body: uneven, key })).status).toBe(400);
    const { data } = await call("GET", "notes?select=body&filter=id.eq.1", { key });
    expect(data).toEqual([{ body: "changed" }]);
  });

  test("rules of other kinds, new tables, and closing one again", async () => {
    await sql(`CREATE TABLE posts (id serial PRIMARY KEY, title text, live boolean DEFAULT false);
               INSERT INTO posts (title, live) VALUES ('out', true), ('draft', false)`);
    await api.setDatabaseApiRules(owner.id, database, {
      table: "posts",
      open: true,
      rules: { ...CLOSED, insert: { who: "signed_in" }, select: { who: "custom", sql: "live" } },
    });
    expect((await call("GET", "posts?select=title")).data).toEqual([{ title: "out" }]);
    const post = { title: "hello" };
    expect((await call("POST", "posts", { body: post })).status).toBe(403);
    const ada = await token("ada");
    expect((await call("POST", "posts", { as: ada, body: post })).count).toBe(1);
    expect((await call("DELETE", "posts?filter=title.eq.out", { as: ada })).count).toBe(0);

    const broken = { ...CLOSED, select: { who: "custom", sql: "no_such_column" } } as const;
    expect(
      api.setDatabaseApiRules(owner.id, database, { table: "posts", open: true, rules: broken }),
    ).rejects.toThrow("no_such_column");
    // What was there before is still there.
    expect((await call("GET", "posts?select=title")).data).toEqual([{ title: "out" }]);

    await api.setDatabaseApiRules(owner.id, database, {
      table: "posts",
      open: false,
      rules: CLOSED,
    });
    expect((await call("GET", "posts")).status).toBe(404);
    // The app's own connection was never held to any of this.
    expect((await sql("SELECT * FROM posts")).rows).toHaveLength(3);
  });

  test("through the package an app uses", async () => {
    interface Task {
      id: number;
      title: string;
      done: boolean;
      due: string | null;
    }
    await sql(
      "CREATE TABLE tasks (id serial PRIMARY KEY, title text, done boolean DEFAULT false, due timestamptz)",
    );
    const anyone = { who: "everyone" } as const;
    await api.setDatabaseApiRules(owner.id, database, {
      table: "tasks",
      open: true,
      rules: { select: anyone, insert: anyone, update: anyone, delete: { who: "signed_in" } },
    });
    const data = createData({ key: publicKey, token: () => null, url: base });
    const tasks = data.table<Task>("tasks");
    const made = await tasks.create({ title: "a, b & c?" });
    expect(made).toEqual({ done: false, due: null, id: made.id, title: "a, b & c?" });
    const due = new Date(0);
    await tasks.insert([
      { due: due.toISOString(), title: "two" },
      { due: due.toISOString(), title: "three" },
    ]);
    expect(await tasks.where("title", "eq", "a, b & c?").first()).toEqual(made);
    expect(
      await tasks.where("due", "lte", due).order("id", "desc").limit(1).rows(["title"]),
    ).toEqual([{ title: "three" }]);
    expect(await tasks.whereNull("due").count()).toBe(1);
    expect(await tasks.whereIn("title", ["two", "three", "x"]).update({ done: true })).toBe(2);
    expect(await tasks.where("done", "eq", true).count()).toBe(2);
    expect(await tasks.upsert({ id: made.id, title: "renamed" }, ["id"])).toBe(1);
    expect((await tasks.where("id", "eq", made.id).first())?.title).toBe("renamed");
    // Not signed in, so there's nothing for them to delete.
    expect(await tasks.where("id", "gt", 0).delete()).toBe(0);
    await expect(tasks.delete()).rejects.toThrow("Say which rows");
  });
});
