/**
 * Functions end to end: a project's folder is deployed with the command line,
 * and its functions are called, watched and scheduled through the package,
 * over a real database.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createData,
  type Data,
  type DataError,
  type Watchable,
} from "../../packages/data/src/index";
import type { Harness } from "./api-harness";
import { enabled } from "./env";
import { startFunctions } from "./functions-harness";

type Project = Awaited<ReturnType<typeof startFunctions>>;
let project: Project | undefined;
let api: Project["api"];
let started: Harness;
let secretKey: string;
let publicKey: string;
let open: Data;
let as: Project["as"];
let cli: Project["cli"];
let edit: Project["edit"];
let outside: ReturnType<typeof Bun.serve>;
const stops: (() => void)[] = [];

const failure = (running: Promise<unknown>) =>
  running.then(
    () => {
      throw new Error("it worked");
    },
    (error: DataError) => ({
      code: error.code,
      data: error.data,
      message: error.message,
      status: error.status,
    }),
  );

function watch<Row, All>(query: Watchable<Row, All>) {
  const seen: All[] = [];
  const errors: DataError[] = [];
  const live = query.live(
    (answer) => seen.push(answer),
    (error) => errors.push(error),
  );
  stops.push(live.stop);
  return { errors, seen, ...live };
}

async function until<T>(look: () => T | Promise<T>, fine: (now: T) => boolean, ms = 10_000) {
  let now = await look();
  for (const end = Date.now() + ms; Date.now() < end; now = await look()) {
    if (fine(now)) return now;
    await Bun.sleep(20);
  }
  throw new Error(`never came; last: ${JSON.stringify(now)}`);
}

const bodies = async (room: string) =>
  (await open.run(api.messages.list, { room })).map((one) => one.body);

describe.skipIf(!enabled)("functions", () => {
  beforeAll(async () => {
    outside = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) =>
        new Response(`${request.headers.get("x-from")} said ${await request.text()}`),
    });
    project = await startFunctions("functions");
    ({ api, as, cli, edit, open, publicKey, secretKey, started } = project);
  }, 60_000);

  afterAll(async () => {
    for (const stop of stops) stop();
    await project?.stop();
    outside?.stop(true);
  });

  test("queries and mutations, as whoever is signed in", async () => {
    const sent = await as("ann").run(api.messages.send, { room: "a", body: "hi" });
    expect(sent).toMatchObject({ author: "ann", body: "hi", room: "a", _version: 1 });
    expect(await open.run(api.messages.count, { room: "a" })).toBe(1);
    expect((await as("ann").run(api.messages.mine)).map((one) => one.body)).toEqual(["hi"]);
    expect(await as("bob").run(api.messages.mine)).toEqual([]);
    expect(await failure(open.run(api.messages.mine))).toMatchObject({
      code: "unauthorized",
      status: 401,
    });
  });

  test("errors tell strangers only what was meant for them", async () => {
    expect(await failure(open.run(api.messages.send, { room: "a", body: "rude" }))).toEqual({
      code: "function_error",
      data: { word: "rude" },
      message: "Be nice.",
      status: 400,
    });
    const crashed = await failure(open.run(api.messages.half, { room: "half" }));
    expect(crashed).toMatchObject({ code: "function_failed", status: 500 });
    expect(crashed.message).not.toContain("secret");
    const owner = createData({ key: secretKey, url: started.base });
    expect((await failure(owner.run(api.messages.half, { room: "half" }))).message).toContain(
      "secret detail",
    );
    expect(await bodies("half")).toEqual([]);
    const wrong = { room: 5 } as unknown as { room: string };
    expect(await failure(open.run(api.messages.list, wrong))).toMatchObject({
      message: "room has to be text",
      status: 400,
    });
    const extra = { room: "a", more: 1 };
    expect((await failure(open.run(api.messages.list, extra))).message).toContain("more");
    // What isn't public might as well not be there.
    for (const name of ["system", "nothing"] as const) {
      const ref = (api.messages as Record<string, never>)[name] as never;
      expect(await failure(open.run(ref, { room: "a", body: "x" } as never))).toMatchObject({
        status: 404,
      });
    }
  });

  test("a part that fails is undone alone", async () => {
    expect(await open.run(api.messages.partly, { room: "partly" })).toEqual({ failed: true });
    expect(await bodies("partly")).toEqual(["kept"]);
  });

  test("changes at the same time all count", async () => {
    await open.run(api.numbers.add, { name: "busy" });
    await Promise.all(
      Array.from({ length: 12 }, () => open.run(api.numbers.add, { name: "busy" })),
    );
    expect(await open.run(api.numbers.get, { name: "busy" })).toBe(13);
  });

  test("SQL and tables", async () => {
    const note = "it's \\ ' ; DROP TABLE orders --";
    const made = await open.run(api.numbers.order, { note, amount: 7 });
    expect(made.row?.note).toBe(note);
    expect(made.again).toMatchObject([{ amount: 7, note }]);
    expect(await open.run(api.numbers.orders, { atLeast: -1 })).toBe(7);
    await failure(open.run(api.numbers.two));
    expect((await started.sql("SELECT 1 FROM orders")).rows.length).toBeGreaterThan(0);
    const refused = await failure(open.run(api.numbers.sneaky));
    expect(refused.status).toBe(500);
    expect(await open.run(api.numbers.orders, { atLeast: 0 })).toBe(7);
  });

  test("search by words, by meaning and by both", async () => {
    const add = (title: string, text: string, topic: string, embedding: number[]) =>
      open.run(api.articles.add, { title, text, topic, embedding });
    const live = watch(open.query(api.articles.search, { words: "pasta" }));
    await until(() => live.seen.length, Boolean);
    await Bun.sleep(1_500);
    await add("Fresh pasta", "Flour and eggs", "food", [1, 0, 0]);
    await add("Wheels", "A bike for eating pasta on", "bikes", [0, 1, 0]);
    await add("Bread", "Flour and water", "food", [0.9, 0.1, 0]);
    const titles = async (words: string, topic?: string) =>
      (await open.run(api.articles.search, { words, topic })).map((one) => one.title);
    // The title counts most, and a search is as live as anything else.
    expect(await titles("pasta")).toEqual(["Fresh pasta", "Wheels"]);
    await until(
      () => live.seen.at(-1),
      (rows) => rows?.length === 2,
    );
    expect(await titles("flour an")).toHaveLength(2);
    expect(await titles("pasta", "bikes")).toEqual(["Wheels"]);
    expect(await titles("psta")).toContain("Fresh pasta");
    expect(await titles("'); drop table x; --")).toEqual([]);
    expect(await titles("!!")).toEqual([]);
    expect(await open.run(api.articles.near, { vector: [1, 0.05, 0] })).toEqual([
      "Fresh pasta",
      "Bread",
    ]);
    expect((await open.run(api.articles.near, { vector: [0, 1, 0], words: "pasta" }))[0]).toBe(
      "Wheels",
    );
    const owner = createData({ key: secretKey, url: started.base });
    const short = { title: "No", text: "", topic: "", embedding: [1, 2] };
    expect((await failure(owner.run(api.articles.add, short))).message).toContain("dimensions");
    expect(await open.run(api.articles.copy, { title: "Bread" })).toEqual(["Bread 2"]);
    // Their own SQL and tables have vectors too.
    await started.sql("CREATE TABLE things (id int, v vector(3)); DROP TABLE things");
  });

  test("a query that's watched runs again when what it read changes", async () => {
    const list = watch(open.query(api.messages.list, { room: "live" }));
    const count = watch(open.query(api.messages.count, { room: "live" }));
    const total = watch(open.query(api.numbers.orders, { atLeast: 100 }));
    await until(() => [list, count, total].every((one) => one.seen.length), Boolean);
    expect([list.seen[0], count.seen[0], total.seen[0]]).toEqual([[], 0, 0]);
    // Give the first connection to the database's changes time to be made.
    await Bun.sleep(1_500);
    let began = Date.now();
    await open.run(api.messages.send, { room: "live", body: "one" });
    await until(
      () => list.seen.at(-1),
      (rows) => rows?.length === 1,
    );
    await until(
      () => count.seen.at(-1),
      (n) => n === 1,
    );
    expect(Date.now() - began).toBeLessThan(2_000);
    // A table, changed by something else entirely.
    began = Date.now();
    await started.sql("INSERT INTO orders (note, amount) VALUES ('big', 500)");
    await until(
      () => total.seen.at(-1),
      (n) => n === 500,
    );
    expect(Date.now() - began).toBeLessThan(2_000);
    // Another room is none of its business.
    const before = list.seen.length;
    await open.run(api.messages.send, { room: "elsewhere", body: "x" });
    await Bun.sleep(300);
    expect(list.seen.length).toBe(before);
    expect(list.errors).toEqual([]);
  });

  test("a watched query's error goes away when it can", async () => {
    let person: string | null = null;
    const data = createData({
      key: publicKey,
      token: () => (person ? started.token(person) : null),
      url: started.base,
    });
    const mine = watch(data.query(api.messages.mine));
    await until(() => mine.errors.length, Boolean);
    expect(mine.errors[0]?.code).toBe("unauthorized");
    person = "ann";
    data.signInChanged();
    await until(
      () => mine.seen.at(-1)?.length,
      (n) => n === 1,
    );
    const wrong = watch(data.query(api.messages.send as never, { room: "a", body: "b" } as never));
    await until(() => wrong.errors.length, Boolean);
    expect(wrong.errors[0]?.message).toContain("Only a query can be watched");
  });

  test("scheduled ones run once, and only if what scheduled them did", async () => {
    await open.run(api.messages.later, { room: "jobs", ms: 300 });
    await open.run(api.messages.never, { room: "jobs" });
    await failure(open.run(api.messages.broken, { room: "jobs" }));
    expect(await bodies("jobs")).toEqual([]);
    await until(
      () => bodies("jobs"),
      (now) => now.length > 0,
    );
    await open.run(api.admin.outside.soon, { room: "acted" });
    await until(
      () => bodies("acted"),
      (now) => now.length > 0,
    );
    await Bun.sleep(600);
    expect(await bodies("jobs")).toEqual(["later"]);
    expect(await bodies("acted")).toEqual(["from an action"]);
  });

  test("schedules go on after the service stops and starts", async () => {
    await open.run(api.messages.later, { room: "restart", ms: 200 });
    await started.restart(() => Bun.sleep(400));
    await until(
      () => bodies("restart"),
      (now) => now.length === 1,
    );
    const { rows } = await started.sql(
      "SELECT count(*)::int AS n FROM _mv.jobs WHERE cron = 'events.hello'",
    );
    expect(
      Number(Object.values(rows[0] ?? {})[0] ?? (rows[0] as unknown as unknown[])?.[0]),
    ).toBeGreaterThan(1);
  });

  test("changes start functions, whoever makes them", async () => {
    const counters = async () =>
      (
        await started.sql(
          "SELECT body->>'name' AS name FROM _mv.documents WHERE collection = 'counters'",
        )
      ).rows.map((row) => String(Object.values(row)[0]));
    let began = Date.now();
    await open.run(api.messages.send, { room: "followed", body: "one" });
    await until(counters, (now) => now.includes("insert one null"));
    expect(Date.now() - began).toBeLessThan(2_000);
    // From SQL, as another program would. An insert isn't what it waits for.
    await started.sql("INSERT INTO orders (note, amount) VALUES ('followed', 1)");
    began = Date.now();
    await started.sql("UPDATE orders SET amount = 2 WHERE note = 'followed'");
    await until(counters, (now) => now.includes("update 1 2"));
    expect(Date.now() - began).toBeLessThan(2_000);
    await started.sql("DELETE FROM orders WHERE note = 'followed'");
    await until(counters, (now) => now.includes("delete 2 undefined"));
    // What isn't saved didn't happen.
    await failure(open.run(api.messages.half, { room: "followed" }));
    await Bun.sleep(300);
    expect((await counters()).filter((name) => name.includes("half"))).toEqual([]);
  });

  test("an action that may is tried again", async () => {
    await open.run(api.events.startShaky);
    const tries = async () => {
      const { rows } = await started.sql(
        "SELECT state, tries FROM _mv.jobs WHERE function = 'events.shaky'",
      );
      return JSON.stringify(rows);
    };
    expect(await until(tries, (now) => now.includes("done"))).toContain("2");
    const owner = createData({ key: secretKey, url: started.base });
    expect((await failure(owner.run(api.events.noKey))).message).toContain("MULTIVRS_PROJECT_KEY");
  });

  test("actions reach out, but never inwards", async () => {
    await cli("env", "set", "TOKEN", "abc");
    const url = `http://127.0.0.1:${outside.port}/`;
    expect(await as("ann").run(api.admin.outside.get, { url })).toEqual({
      status: 200,
      text: "me said hello",
      token: "abc",
    });
    expect(await bodies("outside")).toEqual(["me said hello"]);
    const { hash, ms } = await open.run(api.admin.outside.both);
    expect(hash).toBe("ca9781");
    expect(ms).toBeLessThan(500);
    const tried = await open.run(api.admin.outside.escape);
    for (const [name, result] of Object.entries(tried)) {
      if (name === "environment" && result === "worked: []") continue;
      expect(`${name}: ${result}`).not.toContain("worked");
    }
  });

  test("addresses of their own", async () => {
    const address = `${started.base}/http/${publicKey}`;
    const response = await fetch(`${address}/hook`, {
      body: JSON.stringify({ body: "ping" }),
      headers: { authorization: "Bearer somebody-elses", "x-from": "stripe" },
      method: "POST",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ from: "stripe", got: "ping" });
    expect(response.headers.get("x-mine")).toBe("yes");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    expect(await bodies("hook")).toEqual(["ping"]);
    const file = await fetch(`${address}/files/a%20b/c?x=1`);
    expect(await file.text()).toBe("/files/a%20b/c?x=1");
    expect((await fetch(`${address}/hook`)).status).toBe(404);
    expect((await fetch(`${started.base}/http/${secretKey}/files/a`)).status).toBe(401);
  });

  test("one that never ends or takes everything is stopped, and others go on", async () => {
    const [forever, greedy] = [
      await failure(open.run(api.numbers.forever)),
      await failure(open.run(api.numbers.greedy)),
    ];
    expect([forever.status, greedy.status]).toEqual([503, 503]);
    expect(await open.run(api.numbers.get, { name: "busy" })).toBe(13);
  });

  test("the command line: run, logs, jobs and variables", async () => {
    const run = await cli("run", "messages.mine", "--as", "ann");
    expect(JSON.parse(run.out)).toMatchObject([{ body: "hi" }, { body: "me said hello" }]);
    const internal = await cli("run", "messages.system", '{"room":"cli","body":"x"}');
    expect(internal.code).toBe(0);
    await until(
      async () => (await cli("logs", "--function", "messages.half")).out,
      (out) => out.includes("secret detail"),
    );
    expect((await cli("logs", "--function", "messages.send")).out).toContain("sending to");
    expect((await cli("env", "list")).out).toBe("TOKEN=abc\n");
    expect((await cli("jobs")).out).toContain("messages.system");
    // Nobody does this with the public key.
    const refused = await fetch(`${started.base}/functions/variables`, {
      headers: { "x-api-key": publicKey },
    });
    expect(refused.status).toBe(403);
  });

  test("a deploy that doesn't fit changes nothing; one that does is used at once", async () => {
    const watched = watch(open.query(api.messages.count, { room: "a" }));
    await until(
      () => watched.seen.at(-1),
      (n) => n === 1,
    );
    edit("schema.ts", (text) => text.replace("body: v.string()", "body: v.number()"));
    const typed = await cli("deploy");
    expect([typed.code, typed.err.includes("messages.ts")]).toEqual([1, true]);
    const wrong = await cli("deploy", "--no-check");
    expect(wrong.err).toContain("don't fit its new schema");
    expect(await open.run(api.messages.count, { room: "a" })).toBe(1);

    edit("schema.ts", (text) => text.replace("body: v.number()", "body: v.string()"));
    edit("messages.ts", (text) => text.replace(").length,", ").length + 100,"));
    edit("events.ts", (text) => text.replace("seconds: 1 ", "hours: 1 "));
    const right = await cli("deploy");
    expect(right.err).toBe("");
    expect(await open.run(api.messages.count, { room: "a" })).toBe(101);
    await until(
      () => watched.seen.at(-1),
      (n) => n === 101,
    );

    const back = (await cli("deployments")).out.split("\n")[1]?.split(" ")[0] ?? "";
    expect((await cli("rollback", back)).code).toBe(0);
    expect(await open.run(api.messages.count, { room: "a" })).toBe(1);

    edit("messages.ts", (text) => `${text}\nexport const x = ;`);
    expect((await cli("deploy", "--no-check")).err).toContain("messages.ts:");
  });

  test("its indexes are the dashboard's too", async () => {
    const { listCollections } = await import("../../apps/web/src/lib/databases/documents");
    const list = await listCollections(await started.login());
    expect(list.find((one) => one.name === "messages")?.indexes).toEqual([["room", "likes"]]);
    // Made on the same expression, or it would never be used.
    const { rows } = await started.sql(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = '_mv' AND indexdef LIKE '%likes%'",
    );
    expect(JSON.stringify(rows)).toContain("documents_");
  });
});
