/**
 * Query history and hourly storage sampling, through the app's own services
 * on a throwaway copy of its tables: a database over its plan's storage, or
 * without the add-on, accepts only reads until that's put right.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createServerDatabase,
  type DatabaseLogin,
  dropServerDatabase,
  newDatabaseLogin,
  runDatabaseQuery,
} from "../../apps/web/src/lib/databases/postgres-server";
import { enabled, errorCode, servers } from "./env";

/** A saved query or history entry, as the service returns it. */
type Query = { name: string | null; sql: string; succeeded: boolean | null };
type Queries = typeof import("../../apps/web/src/lib/services/project-database-queries.service");
type Usage = typeof import("../../apps/web/src/lib/services/project-database-usage.service");

// Loaded only when the gate runs, after env.ts has checked the app database is
// on this machine: the app's client needs a database address to load at all.
let prisma: typeof import("../../apps/web/src/lib/prisma").prisma;
let databaseQueries: Queries["databaseQueries"];
let recordQueryRun: Queries["recordQueryRun"];
let saveDatabaseQuery: Queries["saveDatabaseQuery"];
let sampleDatabaseUsage: Usage["sampleDatabaseUsage"];

// The app's configured server is the Postgres 18 one (DATABASES_ADMIN_URL).
const server = servers[1] as (typeof servers)[number];
const run = crypto.randomUUID().slice(0, 8);
let login: DatabaseLogin;
let userId: string;
let databaseId: string;
let subscriptionId: string;

async function storageLimitMb(megabytes: number | null) {
  await prisma.billingSubscription.update({
    where: { id: subscriptionId },
    data: { entitlementOverrides: megabytes === null ? {} : { database_storage_mb: megabytes } },
  });
}

async function readOnlyReason() {
  return (await prisma.projectDatabase.findUniqueOrThrow({ where: { id: databaseId } }))
    .readOnlyReason;
}

async function canWrite() {
  return runDatabaseQuery(login, "insert into notes default values")
    .then(() => true)
    .catch((error) => {
      expect(error.code).toBe("25006");
      return false;
    });
}

beforeAll(async () => {
  if (!enabled) return;
  ({ prisma } = await import("../../apps/web/src/lib/prisma"));
  ({ databaseQueries, recordQueryRun, saveDatabaseQuery } = await import(
    "../../apps/web/src/lib/services/project-database-queries.service"
  ));
  ({ sampleDatabaseUsage } = await import(
    "../../apps/web/src/lib/services/project-database-usage.service"
  ));
  login = newDatabaseLogin(server);
  await createServerDatabase(login);
  await runDatabaseQuery(login, "create table notes (id int generated always as identity)");
  const user = await prisma.user.create({
    data: { email: `gate-${run}@example.test`, name: "Gate test" },
  });
  userId = user.id;
  const database = await prisma.projectDatabase.create({
    data: {
      ownerId: userId,
      name: `gate-${run}`,
      serverId: server.id,
      databaseName: login.databaseName,
      roleName: login.roleName,
      // Sampling never reads the password; these only fill the columns.
      encryptedPassword: "unused",
      iv: "unused",
      authTag: "unused",
    },
  });
  databaseId = database.id;
  // A Pro account with the Database add-on, as Stripe would leave it.
  const subscription = await prisma.billingSubscription.create({
    data: {
      userId,
      stripeCustomerId: `cus_${run}`,
      stripeSubscriptionId: `sub_${run}`,
      stripePriceId: "price_pro",
      stripeProductId: "prod_pro",
      planKey: "pro",
      status: "active",
      items: {
        create: {
          stripeSubscriptionItemId: `si_${run}`,
          stripePriceId: "price_database",
          stripeProductId: "prod_database",
          productKey: "database",
          kind: "add_on",
          quantity: 1,
          active: true,
        },
      },
    },
  });
  subscriptionId = subscription.id;
});

afterAll(async () => {
  if (!enabled) return;
  await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
  await dropServerDatabase(login).catch(() => undefined);
  await prisma.$disconnect();
});

describe.skipIf(!enabled)("query history", () => {
  test("keeps the last 100 runs and every saved query", async () => {
    await saveDatabaseQuery(userId, databaseId, { name: "Kept", sql: "select 'kept'" });
    for (let index = 0; index < 105; index += 1) {
      await recordQueryRun(userId, databaseId, `select ${index}`, index % 7 !== 0, index);
    }
    const { saved, history } = await databaseQueries(userId, databaseId);
    expect(saved.map((query: Query) => query.name)).toEqual(["Kept"]);
    expect(history).toHaveLength(100);
    expect(history[0]?.sql).toBe("select 104");
    expect(history.at(-1)?.sql).toBe("select 5");
    expect(history.find((query: Query) => query.sql === "select 7")?.succeeded).toBe(false);
  });

  test("runs at the same time are all kept, and still trimmed", async () => {
    await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        recordQueryRun(userId, databaseId, `select 'parallel ${index}'`, true, 1),
      ),
    );
    const { history } = await databaseQueries(userId, databaseId);
    expect(history.length).toBeLessThanOrEqual(100);
    expect(history.filter((query: Query) => query.sql.includes("parallel"))).toHaveLength(30);
  });
});

describe.skipIf(!enabled)("storage sampling", () => {
  test("records a reading for the hour", async () => {
    const result = await sampleDatabaseUsage();
    expect(result.failed).toBe(0);
    expect(result.measured).toBeGreaterThanOrEqual(1);
    const row = await prisma.projectDatabase.findUniqueOrThrow({ where: { id: databaseId } });
    expect(Number(row.sizeBytes)).toBeGreaterThan(0);
    expect(await prisma.projectDatabaseSample.count({ where: { databaseId } })).toBe(1);
    expect(await canWrite()).toBe(true);
  });

  test("over the storage limit: reads only, until the limit grows", async () => {
    await storageLimitMb(1);
    expect((await sampleDatabaseUsage()).madeReadOnly).toBe(1);
    expect(await readOnlyReason()).toBe("storage_limit");
    expect(await canWrite()).toBe(false);
    expect((await runDatabaseQuery(login, "select count(*) from notes")).rows[0]).toBeDefined();

    // Sampling again changes nothing while it's still over.
    expect((await sampleDatabaseUsage()).madeReadOnly).toBe(0);

    await storageLimitMb(1024);
    expect((await sampleDatabaseUsage()).madeWritable).toBe(1);
    expect(await readOnlyReason()).toBe(null);
    expect(await canWrite()).toBe(true);
  });

  test("add-on turned off: reads only, until it's back", async () => {
    await storageLimitMb(null);
    await prisma.billingSubscriptionItem.updateMany({
      where: { billingSubscriptionId: subscriptionId },
      data: { active: false },
    });
    await sampleDatabaseUsage();
    expect(await readOnlyReason()).toBe("add_on_off");
    expect(await errorCode(runDatabaseQuery(login, "insert into notes default values"))).toBe(
      "25006",
    );

    await prisma.billingSubscriptionItem.updateMany({
      where: { billingSubscriptionId: subscriptionId },
      data: { active: true },
    });
    await sampleDatabaseUsage();
    expect(await readOnlyReason()).toBe(null);
    expect(await canWrite()).toBe(true);
  });

  test("a server that's down is counted, not fatal", async () => {
    const saved = process.env.DATABASES_ADMIN_URL;
    process.env.DATABASES_ADMIN_URL = saved?.replace(/:(\d+)\//, ":1/");
    try {
      const result = await sampleDatabaseUsage();
      expect(result.failed).toBe(1);
      expect(result.measured).toBe(0);
    } finally {
      process.env.DATABASES_ADMIN_URL = saved;
    }
    expect(await readOnlyReason()).toBe(null);
  });
});
