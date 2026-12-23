/**
 * Live updates end to end, through the package: changes made anywhere reach
 * whoever may see them, nobody else, and nothing is lost on the way.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createData, type Data, type Watchable } from "../../packages/data/src/index";
import { type Harness, startApi } from "./api-harness";
import { asAdmin, enabled, servers } from "./env";

interface Message {
  id: number;
  room: string;
  user_id: string;
  body: string;
}

const server = servers[1] as (typeof servers)[number];
const mine = { who: "owner", column: "user_id" } as const;
let started: Harness;
let login: Awaited<ReturnType<Harness["login"]>>;
let documents: typeof import("../../apps/web/src/lib/databases/documents");
let trusted: Data;
let as: (person: string | null, claims?: Record<string, unknown>) => Data;
const stops: (() => void)[] = [];

/** Watch, keeping every answer, and wait for one that passes. */
function watch<Row>(query: Watchable<Row>) {
  const seen: Row[][] = [];
  const errors: string[] = [];
  const live = query.live(
    (rows) => seen.push(rows),
    (error) => errors.push(error.code),
  );
  stops.push(live.stop);
  return {
    ...live,
    errors,
    seen,
    async until(passes: (rows: Row[]) => boolean, ms = 8_000): Promise<Row[]> {
      for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) {
        const last = seen.at(-1);
        if (last && passes(last)) return last;
      }
      throw new Error(`never came; last: ${JSON.stringify(seen.at(-1))}, errors: ${errors}`);
    },
  };
}

/** Until changes are read from the log, not looked for now and then. */
async function following() {
  for (let tries = 0; tries < 100; tries += 1) {
    const { rows } = await asAdmin(server, (client) =>
      client.query("SELECT FROM pg_stat_replication WHERE usename = $1 AND state = 'streaming'", [
        `${login.roleName}_live`,
      ]),
    );
    if (rows.length) return Bun.sleep(100);
    await Bun.sleep(50);
  }
  throw new Error("nothing follows the database");
}

beforeAll(async () => {
  if (!enabled) return;
  started = await startApi("live");
  documents = await import("../../apps/web/src/lib/databases/documents");
  login = await started.login();
  await started.trust();
  const { api, database, owner } = started;
  const { secretKey } = await api.enableDatabaseApi(owner.id, database);
  const { publicKey } = await api.getDatabaseApi(owner.id, database);
  await started.sql(`CREATE TABLE messages (
    id serial PRIMARY KEY, room text, user_id text, body text)`);
  await api.setDatabaseApiRules(owner.id, database, {
    table: "messages",
    open: true,
    rules: { select: mine, insert: mine, update: mine, delete: mine },
  });
  trusted = createData({ key: secretKey, url: started.base });
  as = (person, claims) =>
    createData({
      key: publicKey ?? "",
      token: () => (person ? started.token(person, claims) : null),
      url: started.base,
    });
});

afterAll(async () => {
  for (const stop of stops) stop();
  await started?.stop();
});

describe.if(enabled)("live updates", () => {
  test("a table can be watched once it's open", async () => {
    await started.sql("CREATE TABLE closed (id int PRIMARY KEY)");
    const early = watch(trusted.table("closed"));
    while (!early.errors.length) await Bun.sleep(10);
    expect(early.errors).toEqual(["not_found"]);
    const { api, database, owner } = started;
    const { tables } = await api.getDatabaseApi(owner.id, database);
    expect(tables.find(({ name }) => name === "messages")?.live).toBe(true);
    expect(tables.find(({ name }) => name === "closed")?.live).toBe(false);
  });

  test("a table is followed however it was opened, and can still be changed", async () => {
    // Postgres refuses changes to a followed table it can't log in full.
    const pg18 = server.version >= 18;
    await started.sql(`
      CREATE TABLE sums (id int PRIMARY KEY, a int, twice int GENERATED ALWAYS AS (a * 2) STORED);
      ALTER TABLE sums ENABLE ROW LEVEL SECURITY;
      INSERT INTO sums VALUES (1, 1);`);
    const sums = watch(trusted.table<{ id: number; a: number }>("sums"));
    await sums.until((rows) => rows.length === 1);
    await following();
    await started.sql("UPDATE sums SET a = 2");
    await sums.until((rows) => rows[0]?.a === 2);
    if (!pg18) return;
    await started.sql("ALTER TABLE sums ADD more int GENERATED ALWAYS AS (a + 1) VIRTUAL");
    await started.sql("UPDATE sums SET a = 3");
    await sums.until((rows) => rows[0]?.a === 3);
    await started.sql("ALTER TABLE sums DROP CONSTRAINT sums_pkey");
    await started.sql("UPDATE sums SET a = 4");
  });

  test("each person gets their own rows, whoever changes them", async () => {
    const adas = as("ada");
    const ada = watch(adas.table<Message>("messages").order("id"));
    const bob = watch(as("bob").table<Message>("messages").order("id"));
    await ada.until((rows) => rows.length === 0);
    await bob.until((rows) => rows.length === 0);
    await following();

    const made = await adas.table<Message>("messages").create({ body: "hi", user_id: "ada" });
    expect(await ada.until((rows) => rows.length === 1)).toEqual([made]);
    // Changed behind the API's back, in one transaction.
    await started.sql(`BEGIN; UPDATE messages SET body = 'edited';
      INSERT INTO messages (user_id, body) VALUES ('bob', 'secret'), ('ada', 'two'); COMMIT`);
    const both = await ada.until((rows) => rows.length === 2);
    expect(both.map(({ body }) => body)).toEqual(["edited", "two"]);
    expect((await bob.until((rows) => rows.length === 1))[0]?.body).toBe("secret");
    await started.sql("UPDATE messages SET user_id = 'bob' WHERE body = 'two'");
    await ada.until((rows) => rows.length === 1);
    await bob.until((rows) => rows.length === 2);
    await started.sql("TRUNCATE messages");
    await ada.until((rows) => rows.length === 0);
    expect(JSON.stringify(ada.seen)).not.toContain("secret");
  });

  test("what doesn't concern a query doesn't wake it", async () => {
    const table = trusted.table<Message>("messages");
    const hall = watch(table.where("room", "eq", "hall").order("id"));
    await hall.until((rows) => rows.length === 0);
    await table.insert([{ room: "attic" }, { room: "cellar" }]);
    await table.insert({ body: "x", room: "hall" });
    await hall.until((rows) => rows.length === 1);
    // Leaving the room counts, and so does coming back.
    await table.where("room", "eq", "hall").update({ room: "attic" });
    await hall.until((rows) => rows.length === 0);
    await table.where("body", "eq", "x").update({ room: "hall" });
    await hall.until((rows) => rows.length === 1);
    expect(hall.seen).toHaveLength(4);
  });

  test("no change is lost while many are made at once", async () => {
    await started.sql("TRUNCATE messages");
    const all = watch(trusted.table<Message>("messages").order("id"));
    const few = watch(trusted.table<Message>("messages").order("id", "desc").limit(3));
    await Promise.all(
      Array.from({ length: 12 }, (_, writer) =>
        asAdmin(
          server,
          async (client) => {
            for (let n = 0; n < 50; n += 1) {
              await client.query("INSERT INTO messages (body) VALUES ($1)", [`${writer}-${n}`]);
            }
          },
          login.databaseName,
        ),
      ),
    );
    const { rows } = await started.sql("SELECT count(*)::int FROM messages");
    const total = Number(rows[0]?.[0]);
    const last = await all.until((now) => now.length === total);
    const newest = await few.until((now) => now[0]?.id === last.at(-1)?.id);
    expect(newest).toEqual(last.slice(-3).reverse());
    const direct = await trusted.table<Message>("messages").order("id").rows();
    expect(last).toEqual(direct);
  }, 90_000);

  test("documents, by their fields and their rules", async () => {
    await documents.createCollection(login, "notes");
    const owned = { who: "owner", column: "owner" } as const;
    const rules = { delete: owned, insert: owned, select: owned, update: owned };
    await documents.updateCollection(login, "notes", { rules });
    const ada = as("ada").documents<{ owner: string; done: boolean }>("notes");
    const open = watch(ada.where("done", "eq", false));
    const theirs = watch(as("bob").documents("notes"));
    await open.until((rows) => rows.length === 0);
    await theirs.until((rows) => rows.length === 0);
    const { _id } = await ada.create({ done: false, owner: "ada" });
    await open.until((rows) => rows[0]?._id === _id);
    await ada.update(_id, { set: { done: true } });
    await open.until((rows) => rows.length === 0);
    await started.sql(`UPDATE _mv.documents SET body = body || '{"done": false}'`);
    expect((await open.until((rows) => rows.length === 1))[0]?._version).toBe(3);
    expect(theirs.seen).toHaveLength(1);

    // Taking the rule away takes the rows away.
    const closed = { who: "nobody" } as const;
    await documents.updateCollection(login, "notes", { rules: { ...rules, select: closed } });
    for (let n = 0; n < 200 && !open.errors.length; n += 1) await Bun.sleep(20);
    expect(open.errors).toEqual(["forbidden"]);
    await documents.updateCollection(login, "notes", { rules });
  });

  test("shows a change at once, and takes it back if it fails", async () => {
    await started.sql("TRUNCATE messages");
    const table = as("ada").table<Message>("messages");
    const rows = watch(table.order("id"));
    await rows.until((now) => now.length === 0);
    const draft = { body: "soon", id: 0, room: "", user_id: "ada" };
    const saving = rows.preview(table.create({ body: "soon", user_id: "ada" }), (now) => [
      ...now,
      draft,
    ]);
    expect(rows.seen.at(-1)).toEqual([draft]);
    const saved = await saving;
    expect(await rows.until((now) => now.length === 1 && now[0]?.id !== 0)).toEqual([saved]);
    const failing = rows.preview(table.create({ user_id: "bob" }), (now) => [...now, draft]);
    expect(rows.seen.at(-1)).toHaveLength(2);
    expect(failing).rejects.toThrow("rules");
    await rows.until((now) => now.length === 1);
  });

  test("carries on after the reader or a person's connection is cut", async () => {
    await started.sql("TRUNCATE messages");
    const rows = watch(trusted.table<Message>("messages").order("id"));
    await rows.until((now) => now.length === 0);
    await following();
    await asAdmin(server, (client) =>
      client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1", [
        `${login.roleName}_live`,
      ]),
    );
    await started.sql("INSERT INTO messages (body) VALUES ('meanwhile')");
    await rows.until((now) => now.length === 1, 15_000);
    await following();
    await started.sql("INSERT INTO messages (body) VALUES ('after')");
    await rows.until((now) => now.length === 2);
    // Nothing is kept for a reader that's gone.
    const { rows: slots } = await asAdmin(server, (client) =>
      client.query("SELECT active FROM pg_replication_slots WHERE database = $1", [
        login.databaseName,
      ]),
    );
    expect(slots).toEqual([{ active: true }]);
  });

  test("a sign-in is renewed as it runs out, and one that isn't ends", async () => {
    let asked = 0;
    const { publicKey } = await started.api.getDatabaseApi(started.owner.id, started.database);
    const data = createData({
      key: publicKey ?? "",
      token: () => {
        asked += 1;
        return started.token("ada", { exp: Math.floor(Date.now() / 1000) + 23 });
      },
      url: started.base,
    });
    const rows = watch(data.table<Message>("messages"));
    await rows.until((now) => now.length === 0);
    for (let n = 0; n < 100 && asked < 2; n += 1) await Bun.sleep(100);
    expect(asked).toBeGreaterThan(1);
    expect(rows.errors).toEqual([]);

    const socket = new WebSocket(`${started.base.replace("http", "ws")}/live`);
    const heard: { type: string; error?: { code: string } }[] = [];
    const closed = new Promise((resolve) => {
      socket.onclose = resolve;
    });
    socket.onmessage = ({ data }) => heard.push(JSON.parse(String(data)));
    socket.onopen = async () =>
      socket.send(
        JSON.stringify({
          key: publicKey,
          token: await started.token("ada", { exp: Math.floor(Date.now() / 1000) + 3 }),
          type: "hello",
        }),
      );
    await closed;
    expect(heard.map(({ type }) => type)).toEqual(["ready", "token", "error"]);
    expect(heard.at(-1)?.error?.code).toBe("unauthorized");
  }, 30_000);

  test("refuses a wrong key, and wrong questions", async () => {
    const wrong = createData({ key: "pk_data_wrong", url: started.base });
    const first = watch(wrong.table("messages"));
    const second = watch(trusted.table("messages").where("nothing", "eq", 1));
    const third = watch(trusted.table("no_such_table"));
    for (let n = 0; n < 200 && !(first.errors[0] && second.errors[0] && third.errors[0]); n += 1)
      await Bun.sleep(20);
    expect([first.errors, second.errors, third.errors]).toEqual([
      ["unauthorized"],
      ["bad_request"],
      ["not_found"],
    ]);
  });

  test("the reader's login can't be used by the customer", async () => {
    const { rows } = await asAdmin(server, (client) =>
      client.query(
        "SELECT rolreplication, rolsuper, rolcreatedb FROM pg_roles WHERE rolname = $1",
        [login.roleName],
      ),
    );
    expect(rows).toEqual([{ rolcreatedb: false, rolreplication: false, rolsuper: false }]);
    expect(started.sql(`SET ROLE "${login.roleName}_live"`)).rejects.toThrow("permission denied");
  });

  test("closing it, pausing and deleting work while people watch", async () => {
    const rows = watch(trusted.table<Message>("messages"));
    await rows.until(() => true);
    await following();
    const { api, database, owner, services } = started;
    await api.setDatabaseApiRules(owner.id, database, {
      open: false,
      rules: { select: mine, insert: mine, update: mine, delete: mine },
      table: "messages",
    });
    for (let n = 0; n < 300 && !rows.errors.length; n += 1) await Bun.sleep(50);
    expect(rows.errors).toEqual(["not_found"]);

    const { setServerDatabaseLogin } = await import(
      "../../apps/web/src/lib/databases/postgres-server"
    );
    await setServerDatabaseLogin(login.server, login.databaseName, false);
    await setServerDatabaseLogin(login.server, login.databaseName, true);
    const notes = watch(trusted.documents("notes"));
    await notes.until(() => true, 15_000);
    await following();
    await services.deleteProjectDatabase(owner.id, database);
    const { rows: left } = await asAdmin(server, (client) =>
      client.query("SELECT rolname FROM pg_roles WHERE rolname LIKE $1", [`${login.roleName}%`]),
    );
    expect(left).toEqual([]);
  }, 60_000);
});
