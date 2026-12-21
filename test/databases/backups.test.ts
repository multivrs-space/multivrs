/**
 * The backup job (infra/database-jobs) on real Postgres 17 and 18 servers:
 * nightly dumps, restoring one into a database, the weekly restore drill, and
 * a failed dump leaving nothing behind.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createServerDatabase,
  type DatabaseLogin,
  dropServerDatabase,
  newDatabaseLogin,
  runDatabaseQuery,
} from "../../apps/web/src/lib/databases/postgres-server";
import { asAdmin, enabled, servers } from "./env";
import { job } from "./jobs";

const made: DatabaseLogin[] = [];
const folders: string[] = [];

afterAll(async () => {
  if (!enabled) return;
  await Promise.all(made.map((login) => dropServerDatabase(login).catch(() => undefined)));
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

function dumpsOf(store: string, databaseName: string) {
  const folder = join(store, databaseName);
  try {
    return readdirSync(folder).map((name) => ({
      key: `${databaseName}/${name}`,
      bytes: statSync(join(folder, name)).size,
    }));
  } catch {
    return [];
  }
}

describe.skipIf(!enabled).each(servers)("Postgres $version backups", (server) => {
  // Each server's databases, so one server's run sees only its own.
  test("dump, restore into a database, and drill", async () => {
    const store = mkdtempSync(join(tmpdir(), "multivrs-backups-"));
    folders.push(store);
    const source = newDatabaseLogin(server);
    await createServerDatabase(source);
    made.push(source);
    await runDatabaseQuery(
      source,
      "create table notes (id int primary key, body text); insert into notes select g, 'note ' || g from generate_series(1, 250) g",
    );

    const backup = await job(server.version, store, "backup-all");
    expect(backup.log).toContain(`dumped ${source.databaseName}`);
    expect(backup.code).toBe(0);
    const [dump] = dumpsOf(store, source.databaseName);
    expect(dump?.bytes).toBeGreaterThan(0);

    // Restored into a fresh database, it belongs to that database's login.
    const target = newDatabaseLogin(server);
    await createServerDatabase(target);
    made.push(target);
    const restore = await job(server.version, store, "restore", {
      SOURCE_KEY: dump?.key ?? "",
      TARGET_DATABASE: target.databaseName,
    });
    expect(restore.code).toBe(0);
    expect((await runDatabaseQuery(target, "select count(*), max(body) from notes")).rows).toEqual([
      ["250", "note 99"],
    ]);
    await runDatabaseQuery(target, "insert into notes values (251, 'mine')");

    // The drill restores a dump, and fails the run for a database with none
    // (the target was made after tonight's dumps).
    const drill = await job(server.version, store, "drill");
    expect(drill.log).toMatch(/drill restored db_[0-9a-f]{12}\/.+: 1 tables, 250 rows/);
    expect(drill.log).toContain(`${target.databaseName} has no dump`);
    expect(drill.code).not.toBe(0);
    // Drills clean up their scratch database.
    const scratch = await asAdmin(server, (client) =>
      client.query("select datname from pg_database where datname like 'drill_%'"),
    );
    expect(scratch.rows).toEqual([]);
  }, 120_000);

  test("a restore refuses keys and targets that aren't ours", async () => {
    const store = mkdtempSync(join(tmpdir(), "multivrs-backups-"));
    folders.push(store);
    const bad = await job(server.version, store, "restore", {
      SOURCE_KEY: "../etc/passwd",
      TARGET_DATABASE: "postgres",
    });
    expect(bad.code).not.toBe(0);
    expect(bad.log).toContain("not a dump key");
  });
});

describe.skipIf(!enabled)("a dump that fails", () => {
  test("Postgres 17 tools on a Postgres 18 server: the run fails and keeps no file", async () => {
    // What happened on 16 December: pg_dump 17 refuses a newer server.
    const server = servers[1] as (typeof servers)[number];
    const store = mkdtempSync(join(tmpdir(), "multivrs-backups-"));
    folders.push(store);
    const login = newDatabaseLogin(server);
    await createServerDatabase(login);
    made.push(login);

    const run = await job(
      "18",
      store,
      "backup-all",
      {},
      process.env.DATABASES_TEST_OLD_JOBS_IMAGE ?? "",
    );
    expect(run.code).not.toBe(0);
    expect(run.log).toContain(`dump of ${login.databaseName} failed`);
    expect(dumpsOf(store, login.databaseName)).toEqual([]);
  }, 120_000);
});

describe.skipIf(!enabled)("how long dumps are kept", () => {
  test("every night's but Sunday's is marked to expire after a week", async () => {
    const server = servers[0] as (typeof servers)[number];
    const login = newDatabaseLogin(server);
    await createServerDatabase(login);
    made.push(login);
    const tools = mkdtempSync(join(tmpdir(), "multivrs-tools-"));
    folders.push(tools);
    const script = (name: string, body: string) =>
      writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    // In place of the cloud: say what would be sent.
    script("aws", 'echo "aws $*"; [ "$2" != cp ] || cat >/dev/null');
    for (const [weekday, marked] of [
      [6, true],
      [7, false],
    ] as const) {
      script(
        "date",
        `case "$*" in *%u*) echo ${weekday} ;; *) exec /bin/busybox date "$@" ;; esac`,
      );
      const run = await job("17", tools, "backup-all", {
        BACKUP_DIR: "",
        BACKUP_BUCKET: "bucket",
        PATH: "/backups:/usr/local/bin:/usr/bin:/bin",
      });
      expect(run.log).toContain(`dumped ${login.databaseName}`);
      expect(run.code).toBe(0);
      expect(run.log.includes("put-object-tagging")).toBe(marked);
    }
  }, 120_000);
});
