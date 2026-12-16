/**
 * Customer databases on real Postgres 17 and 18 servers: isolation, the table
 * editor, the SQL editor, metrics and read-only, under concurrency and when
 * things fail.
 */
import { afterAll, describe, expect, test } from "bun:test";
import {
  createServerDatabase,
  type DatabaseLogin,
  databaseConnections,
  dropServerDatabase,
  measureServerDatabases,
  newDatabaseLogin,
  runDatabaseQuery,
  setServerDatabaseReadOnly,
  topStatements,
  withDatabase,
} from "../../apps/web/src/lib/databases/postgres-server";
import {
  createTable,
  deleteTableRows,
  insertTableRow,
  readTable,
  schemaOutline,
  updateTableRow,
} from "../../apps/web/src/lib/databases/table-editor";
import { asAdmin, enabled, errorCode, servers } from "./env";

const made: DatabaseLogin[] = [];

async function newDatabase(server: (typeof servers)[number]) {
  const login = newDatabaseLogin(server);
  await createServerDatabase(login);
  made.push(login);
  return login;
}

async function notesTable(login: DatabaseLogin) {
  await createTable(login, "public", "notes", [
    { name: "id", type: "identity", nullable: false, primary: true, unique: false, default: null },
    { name: "body", type: "text", nullable: true, primary: false, unique: false, default: null },
    {
      name: "pinned",
      type: "bool",
      nullable: false,
      primary: false,
      unique: false,
      default: "false",
    },
  ]);
}

afterAll(async () => {
  if (!enabled) return;
  await Promise.all(made.map((login) => dropServerDatabase(login).catch(() => undefined)));
});

describe.skipIf(!enabled).each(servers)("Postgres $version", (server) => {
  describe("isolation", () => {
    test("a login reaches its own database and no other", async () => {
      const [a, b] = await Promise.all([newDatabase(server), newDatabase(server)]);
      expect(
        await withDatabase(a, async (client) => (await client.query("select 1 as one")).rows[0]),
      ).toEqual({ one: 1 });
      // Its password on someone else's database, and on the server's own.
      for (const databaseName of [b.databaseName, "postgres", "template1"]) {
        expect(await errorCode(withDatabase({ ...a, databaseName }, async () => null))).toBe(
          "42501",
        );
      }
    });

    test("a login cannot grant itself more", async () => {
      const login = await newDatabase(server);
      const result = await runDatabaseQuery(
        login,
        "select rolsuper, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user",
      );
      expect(result.rows[0]).toEqual([false, false, false]);
      expect(await errorCode(runDatabaseQuery(login, "create role intruder"))).toBe("42501");
    });
  });

  describe("table editor", () => {
    test("rows go in, come back filtered and sorted, change and go", async () => {
      const login = await newDatabase(server);
      await notesTable(login);
      for (const body of ["banana", "apple", "cherry"]) {
        await insertTableRow(login, "public", "notes", { body });
      }
      const page = await readTable(login, "public", "notes", {
        limit: 2,
        offset: 0,
        filters: [{ column: "body", operator: "contains", value: "an" }],
        sort: [{ column: "body", direction: "asc" }],
      });
      expect(page.total).toBe(1);
      expect(page.rows.map((row: unknown[]) => row[1])).toEqual(["banana"]);

      const all = await readTable(login, "public", "notes", {
        limit: 2,
        offset: 0,
        filters: [],
        sort: [{ column: "body", direction: "desc" }],
      });
      expect(all.total).toBe(3);
      expect(all.rows.map((row: unknown[]) => row[1])).toEqual(["cherry", "banana"]);

      const id = all.rows[0]?.[0] as number;
      await updateTableRow(login, "public", "notes", { id }, { pinned: "true" });
      expect(
        (await runDatabaseQuery(login, `select pinned from notes where id = ${id}`)).rows,
      ).toEqual([[true]]);
      expect(await deleteTableRows(login, "public", "notes", [{ id }])).toEqual({ deleted: 1 });
    });

    test("a default is stored as a value, never run as SQL", async () => {
      const login = await newDatabase(server);
      const attack = "x'); drop table notes; --";
      await createTable(login, "public", "notes", [
        {
          name: "id",
          type: "identity",
          nullable: false,
          primary: true,
          unique: false,
          default: null,
        },
        {
          name: "body",
          type: "text",
          nullable: true,
          primary: false,
          unique: false,
          default: attack,
        },
      ]);
      await insertTableRow(login, "public", "notes", {});
      expect((await runDatabaseQuery(login, "select body from notes")).rows).toEqual([[attack]]);
    });

    test("changing a row that isn't there changes nothing", async () => {
      const login = await newDatabase(server);
      await notesTable(login);
      await insertTableRow(login, "public", "notes", { body: "kept" });
      await expect(
        updateTableRow(login, "public", "notes", { id: 999 }, { body: "gone" }),
      ).rejects.toThrow();
      expect((await runDatabaseQuery(login, "select body from notes")).rows).toEqual([["kept"]]);
    });
  });

  describe("SQL editor", () => {
    test("results stop at 500 rows and say so", async () => {
      const login = await newDatabase(server);
      const result = await runDatabaseQuery(login, "select g from generate_series(1, 600) g");
      expect(result.rows).toHaveLength(500);
      expect(result.truncated).toBe(true);
      expect(result.rowCount).toBe(600);
    });

    test("several statements run in order and show the last with rows", async () => {
      const login = await newDatabase(server);
      const result = await runDatabaseQuery(
        login,
        "create table t (n int); insert into t values (1), (2); select sum(n) as total from t; drop table t",
      );
      expect(result.statements).toBe(4);
      expect(result.columns.map((column: { name: string }) => column.name)).toEqual(["total"]);
    });

    test("suggestions get each table's columns as a list of names", async () => {
      // As text, '{id,body}', the editor's suggestions looped until the page crashed.
      const login = await newDatabase(server);
      await notesTable(login);
      const outline = await schemaOutline(login);
      expect(outline).toEqual([
        { schema: "public", table: "notes", columns: ["id", "body", "pinned"] },
      ]);
    });
  });

  describe("metrics and storage limits", () => {
    test("each database is measured, with its connections and statements", async () => {
      const login = await newDatabase(server);
      await notesTable(login);
      await runDatabaseQuery(login, "select count(*) from notes");
      const usage = (await measureServerDatabases(server)).find(
        (item) => item.databaseName === login.databaseName,
      );
      expect(usage?.sizeBytes).toBeGreaterThan(0n);
      expect(usage?.commits).toBeGreaterThan(0n);

      const connections = await databaseConnections(server, login.databaseName);
      expect(connections.limit).toBe(20);
      const statements = await topStatements(server, login.databaseName);
      expect(statements?.some((statement) => statement.query.includes("notes"))).toBe(true);
    });

    test("read-only stops writes, keeps reads, and lifts", async () => {
      const login = await newDatabase(server);
      await notesTable(login);
      await setServerDatabaseReadOnly(server, login.databaseName, true);
      expect(await errorCode(insertTableRow(login, "public", "notes", { body: "no" }))).toBe(
        "25006",
      );
      expect((await runDatabaseQuery(login, "select count(*) from notes")).rows).toEqual([["0"]]);
      await setServerDatabaseReadOnly(server, login.databaseName, false);
      await insertTableRow(login, "public", "notes", { body: "yes" });
      expect((await runDatabaseQuery(login, "select count(*) from notes")).rows).toEqual([["1"]]);
    });
  });

  describe("concurrency", () => {
    test("15 writers at once all land, each once", async () => {
      // Each dashboard request opens its own connection; 20 is the limit.
      const login = await newDatabase(server);
      await notesTable(login);
      await Promise.all(
        Array.from({ length: 15 }, (_, index) =>
          insertTableRow(login, "public", "notes", { body: `row ${index}` }),
        ),
      );
      const result = await runDatabaseQuery(
        login,
        "select count(*), count(distinct id), count(distinct body) from notes",
      );
      expect(result.rows).toEqual([["15", "15", "15"]]);
    });

    test("10 edits of one row at once each change exactly that row", async () => {
      const login = await newDatabase(server);
      await notesTable(login);
      await insertTableRow(login, "public", "notes", { body: "start" });
      await insertTableRow(login, "public", "notes", { body: "other" });
      const id = (await runDatabaseQuery(login, "select id from notes where body = 'start'"))
        .rows[0]?.[0];
      await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          updateTableRow(login, "public", "notes", { id: id as number }, { body: `edit ${index}` }),
        ),
      );
      const rows = (await runDatabaseQuery(login, "select body from notes order by id")).rows;
      expect(rows[0]?.[0]).toMatch(/^edit \d$/);
      expect(rows[1]).toEqual(["other"]);
    });

    test("databases made at the same time are all separate", async () => {
      const logins = await Promise.all(Array.from({ length: 5 }, () => newDatabase(server)));
      expect(new Set(logins.map((login) => login.databaseName)).size).toBe(5);
      const names = await Promise.all(
        logins.map((login) => runDatabaseQuery(login, "select current_database()")),
      );
      expect(names.map((result: { rows: unknown[][] }) => result.rows[0]?.[0])).toEqual(
        logins.map((login) => login.databaseName),
      );
    });

    test("one database holds at most 20 connections, then recovers", async () => {
      const login = await newDatabase(server);
      const held = await Promise.allSettled(
        Array.from({ length: 24 }, () =>
          withDatabase(login, (client) => client.query("select pg_sleep(1.5)")),
        ),
      );
      const refused = held.filter((item) => item.status === "rejected");
      expect(held.filter((item) => item.status === "fulfilled").length).toBeLessThanOrEqual(20);
      expect(refused.length).toBeGreaterThanOrEqual(4);
      for (const item of refused) {
        expect((item as PromiseRejectedResult).reason.code).toBe("53300");
      }
      expect((await runDatabaseQuery(login, "select 1")).rows).toEqual([[1]]);
    });
  });

  describe("failures", () => {
    test("a connection dropped mid-query fails that query only", async () => {
      const login = await newDatabase(server);
      // Its outcome is caught at once, so the drop isn't an unhandled error.
      const slow = errorCode(runDatabaseQuery(login, "select pg_sleep(10)"));
      await Bun.sleep(500);
      await asAdmin(server, (client) =>
        client.query(
          "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
          [login.databaseName],
        ),
      );
      expect(await slow).toBe("57P01");
      expect((await runDatabaseQuery(login, "select 1")).rows).toEqual([[1]]);
    });

    test("a server that's down fails fast instead of hanging", async () => {
      const login = await newDatabase(server);
      const started = performance.now();
      const code = await errorCode(
        runDatabaseQuery({ ...login, server: { ...server, port: 1 } }, "select 1"),
      );
      expect(code).toBe("ECONNREFUSED");
      expect(performance.now() - started).toBeLessThan(11_000);
    });

    test("a query that runs past 15 seconds is stopped", async () => {
      const login = await newDatabase(server);
      expect(await errorCode(runDatabaseQuery(login, "select pg_sleep(20)"))).toBe("57014");
    }, 30_000);
  });
});
