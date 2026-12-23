/**
 * Documents end to end: collections made by the app, used through the
 * package by people the real API service holds to the rules.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createData, type Data, type DataError } from "../../packages/data/src/index";
import { type Harness, startApi } from "./api-harness";
import { enabled } from "./env";

type Documents = typeof import("../../apps/web/src/lib/databases/documents");
interface Note {
  owner: string;
  title: string;
  stars?: number;
  tags?: string[];
  room?: { name: string };
}

const nobody = { who: "nobody" } as const;
const everyone = { who: "everyone" } as const;
const mine = { who: "owner", column: "owner" } as const;
let started: Harness;
let documents: Documents;
let login: Awaited<ReturnType<Harness["login"]>>;
let server: Data;
let ada: Data;
let bob: Data;
let stranger: Data;

async function refused(promise: Promise<unknown>) {
  const error = (await promise.then(
    () => ({ code: "it worked" }),
    (failure) => failure,
  )) as DataError;
  return error.code;
}

beforeAll(async () => {
  if (!enabled) return;
  started = await startApi("documents");
  documents = await import("../../apps/web/src/lib/databases/documents");
  login = await started.login();
  await started.trust();
  const { secretKey } = await started.api.enableDatabaseApi(started.owner.id, started.database);
  const { publicKey } = await started.api.getDatabaseApi(started.owner.id, started.database);
  const as = (person: string | null) =>
    createData({
      key: publicKey ?? "",
      token: () => (person ? started.token(person) : null),
      url: started.base,
    });
  server = createData({ key: secretKey, url: started.base });
  ada = as("ada");
  bob = as("bob");
  stranger = as(null);
});

afterAll(() => started?.stop());

describe.if(enabled)("documents", () => {
  test("a new collection is closed to everyone but the server", async () => {
    expect(await refused(server.documents("notes").list())).toBe("not_found");
    await documents.createCollection(login, "notes");
    expect(documents.createCollection(login, "notes")).rejects.toThrow("already");
    expect(await server.documents("notes").list()).toEqual([]);
    expect(await refused(ada.documents("notes").list())).toBe("forbidden");
    expect(await refused(ada.documents("nothing").list())).toBe("not_found");
    // It isn't a table: the tables' API and the API's login can't reach it.
    expect(await refused(server.table("documents").rows())).toBe("not_found");
    const role = `${login.roleName}_api`;
    expect(started.sql(`SET ROLE "${role}"; SELECT * FROM _mv.documents`)).rejects.toThrow(
      "permission denied",
    );
  });

  test("people see and change only their own", async () => {
    await documents.updateCollection(login, "notes", {
      rules: { select: mine, insert: mine, update: mine, delete: mine },
    });
    const notes = ada.documents<Note>("notes");
    const made = await notes.create({ owner: "ada", title: 'it\'s "new" ✓' });
    expect(made).toMatchObject({ _version: 1, owner: "ada", title: 'it\'s "new" ✓' });
    expect(Object.keys(made)).toEqual(expect.arrayContaining(["_id", "_createdAt", "_updatedAt"]));
    expect(await notes.get(made._id)).toEqual(made);
    expect(await notes.list()).toEqual([made]);

    expect(await refused(notes.create({ owner: "bob", title: "fake" }))).toBe("forbidden");
    expect(await refused(notes.update(made._id, { set: { owner: "bob" } }))).toBe("forbidden");
    const others = bob.documents<Note>("notes");
    expect(await others.list()).toEqual([]);
    expect(await refused(others.get(made._id))).toBe("not_found");
    expect(await refused(others.update(made._id, { set: { title: "x" } }))).toBe("not_found");
    expect(await refused(others.set(made._id, { owner: "bob", title: "x" }))).toBe("not_found");
    expect(await refused(others.delete(made._id))).toBe("not_found");
    expect(await refused(stranger.documents("notes").list())).toBe("forbidden");
    expect(await notes.get(made._id)).toEqual(made);
    await notes.delete(made._id);
    expect(await refused(notes.get(made._id))).toBe("not_found");
  });

  test("changes in place, and versions", async () => {
    const notes = server.documents<Note>("notes");
    await notes.set("one", { owner: "ada", title: "one" });
    expect(await refused(notes.create({ _id: "one", owner: "ada", title: "one" }))).toBe(
      "conflict",
    );
    // Everyone's count is counted, however they collide.
    await Promise.all(
      Array.from({ length: 30 }, () => notes.update("one", { increment: { stars: 1 } })),
    );
    const now = await notes.update("one", {
      push: { tags: "a" },
      remove: ["title"],
      set: { "room.name": "hall" },
    });
    expect(now).toMatchObject({ _version: 32, room: { name: "hall" }, stars: 30, tags: ["a"] });
    expect(now.title).toBeUndefined();
    expect(Date.parse(now._updatedAt)).toBeGreaterThan(Date.parse(now._createdAt));

    expect(await refused(notes.set("one", { owner: "x", title: "" }, { version: 31 }))).toBe(
      "conflict",
    );
    expect(await refused(notes.set("new", { owner: "x", title: "" }, { version: 1 }))).toBe(
      "not_found",
    );
    expect(await refused(notes.update("one", { increment: { owner: 1 } }))).toBe("bad_request");
    expect(await refused(notes.set("one", { _id: "two" } as never))).toBe("bad_request");
    await notes.delete("one", { version: 32 });
  });

  test("several changes, all or none", async () => {
    const notes = server.documents<Note>("notes");
    await notes.set("from", { owner: "a", stars: 5, title: "" });
    await notes.set("to", { owner: "b", stars: 0, title: "" });
    const move = (by: number, version?: number) =>
      server.batch([
        { collection: "notes", data: { increment: { stars: -by } }, do: "update", id: "from" },
        {
          collection: "notes",
          data: { increment: { stars: by } },
          do: "update",
          id: "to",
          version,
        },
      ]);
    await move(2);
    expect(await refused(move(2, 1))).toBe("conflict");
    expect((await notes.get("from")).stars).toBe(3);
    expect((await notes.get("to")).stars).toBe(2);
    await server.batch([
      { collection: "notes", do: "delete", id: "from" },
      { collection: "notes", do: "delete", id: "to" },
    ]);
  });

  test("finds, sorts and pages, whatever the values", async () => {
    await documents.createCollection(login, "things");
    const things = server.documents<Record<string, unknown>>("things");
    const values = [3, 1, 2, "b", "a", null, true, [1, 2], { x: 1 }];
    for (const [at, n] of values.entries()) await things.set(`t${at}`, { at, n });
    await things.set("t9", { at: 9 });
    const ats = async (query: { list(): Promise<Record<string, unknown>[]> }) =>
      (await query.list()).map((one) => one.at);
    const by = things.order("at");
    expect(await ats(by.where("n", "eq", 2))).toEqual([2]);
    expect(await ats(by.where("n", "eq", null))).toEqual([5, 9]);
    expect(await ats(by.where("n", "gt", 1))).toEqual([0, 2]);
    expect(await ats(by.where("n", "lte", "a"))).toEqual([4]);
    expect(await ats(by.where("n", "in", ["b", true, 1]))).toEqual([1, 3, 6]);
    expect(await ats(by.where("n", "contains", 2))).toEqual([7]);
    expect(await ats(by.where("n.x", "eq", 1))).toEqual([8]);
    expect(await ats(by.where("n", "neq", 3).where("at", "lt", 3))).toEqual([1, 2]);
    expect(await ats(by.where("_id", "in", ["t1", "t2"]))).toEqual([1, 2]);
    expect(await ats(by.where("n", "eq", "'; DROP TABLE x --"))).toEqual([]);

    for (const order of [things.order("n", "desc"), things.order("at"), things.limit(3)]) {
      const seen: unknown[] = [];
      let page = await order.limit(3).page();
      seen.push(...page.documents);
      while (page.next) {
        page = await order.limit(3).after(page.next).page();
        seen.push(...page.documents);
      }
      expect(new Set(seen.map((one) => (one as { _id: string })._id)).size).toBe(10);
    }
    for (const bad of ["a'b", "a}b", "_secret", "a..b"]) {
      expect(await refused(things.where(bad, "eq", 1).list())).toBe("bad_request");
    }
    expect(await refused(things.where("n", "gt", { x: 1 }).list())).toBe("bad_request");
  });

  test("a big collection needs an index, and uses it", async () => {
    await documents.createCollection(login, "events");
    await started.sql(`INSERT INTO _mv.documents (collection, id, body)
      SELECT 'events', 'e' || n, jsonb_build_object('kind', 'k' || n % 500, 'n', n)
        FROM generate_series(1, 6000) n; ANALYZE _mv.documents`);
    const events = server.documents<{ kind: string; n: number }>("events");
    const some = events.where("kind", "eq", "k7").order("n", "desc");
    expect(await refused(some.list())).toBe("bad_request");
    // Reading in the order they were made, or by id, never needs one.
    expect(await events.limit(2).list()).toHaveLength(2);
    expect((await events.get("e5")).n).toBe(5);

    const fields = { fields: ["kind", "n"] };
    await documents.addCollectionIndex(login, "events", fields);
    expect(documents.addCollectionIndex(login, "events", fields)).rejects.toThrow("already");
    expect((await some.list()).map(({ n }) => n).slice(0, 3)).toEqual([5507, 5007, 4507]);
    const plan = await started.sql(`EXPLAIN SELECT d.id FROM _mv.documents d
      WHERE d.collection = 'events'
        AND COALESCE(d.body #> '{kind}'::text[], 'null'::jsonb) = '"k7"'::text::jsonb
      ORDER BY COALESCE(d.body #> '{n}'::text[], 'null'::jsonb) DESC, d.id DESC LIMIT 5`);
    expect(JSON.stringify(plan.rows)).toMatch(/Index.*documents_[0-9a-f]{20}/);
    const random = Buffer.from(crypto.getRandomValues(new Uint8Array(9_000))).toString("base64");
    expect(await refused(events.create({ kind: random, n: 1 }))).toBe("bad_request");
    await documents.removeCollectionIndex(login, "events", fields);
    expect(await refused(some.list())).toBe("bad_request");
    await documents.deleteCollection(login, "events");
    expect(await refused(events.list())).toBe("not_found");
    expect(
      (await started.sql("SELECT 1 FROM _mv.documents WHERE collection = 'events'")).rows,
    ).toEqual([]);
  });

  test("holds documents to the collection's schema", async () => {
    await documents.updateCollection(login, "notes", {
      rules: { select: everyone, insert: everyone, update: everyone, delete: nobody },
      schema: {
        type: "object",
        required: ["title"],
        properties: { title: { type: "string", maxLength: 5 }, stars: { type: "integer" } },
      },
    });
    const notes = stranger.documents<Record<string, unknown>>("notes");
    const good = await notes.create({ title: "ok" });
    const long = notes.create({ title: "too long" });
    expect(long).rejects.toThrow("title:");
    expect(await refused(long)).toBe("bad_request");
    expect(await refused(notes.update(good._id, { set: { stars: 1.5 } }))).toBe("bad_request");
    expect(await refused(notes.update(good._id, { remove: ["title"] }))).toBe("bad_request");
    expect(await refused(notes.delete(good._id))).toBe("forbidden");
    // The dashboard's own editor holds to it as well.
    expect(documents.saveDocument(login, "notes", { body: {} })).rejects.toThrow("schema");
    await documents.updateCollection(login, "notes", { schema: null });
    expect((await notes.create({}))._version).toBe(1);
  });

  test("the dashboard's list, editor and counts", async () => {
    await documents.createCollection(login, "pages");
    for (let n = 0; n < 53; n += 1) {
      await documents.saveDocument(login, "pages", { body: { n }, id: `p ${n}` });
    }
    const first = await documents.listDocuments(login, "pages", {});
    expect(first.documents).toHaveLength(50);
    expect(first.documents[0]?.body).toEqual({ n: 52 });
    const rest = await documents.listDocuments(login, "pages", { after: first.next ?? "" });
    expect(rest.documents.map(({ body }) => body.n)).toEqual([2, 1, 0]);
    expect(rest.next).toBeNull();
    const edit = { body: { n: "changed" }, id: "p 1", version: 1 };
    expect((await documents.saveDocument(login, "pages", edit)).version).toBe(2);
    expect(documents.saveDocument(login, "pages", edit)).rejects.toThrow("changed while");
    await documents.deleteDocument(login, "pages", "p 1");
    const found = (await documents.listCollections(login)).find(({ name }) => name === "pages");
    expect(found?.documents).toBe(52);
    const { listDatabaseTables } = await import("../../apps/web/src/lib/databases/postgres-server");
    expect(await listDatabaseTables(login)).toEqual([]);
  });
});
