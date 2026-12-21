/**
 * Free databases, Development sides, pausing, moving and extra storage,
 * through the app's own services on throwaway servers, with the real backup
 * job doing the dumping and loading.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { runDatabaseQuery } from "../../apps/web/src/lib/databases/postgres-server";
import { enabled, servers } from "./env";
import { startCloud } from "./jobs";

type Services = typeof import("../../apps/web/src/lib/services/project-database.service");
type Lifecycle =
  typeof import("../../apps/web/src/lib/services/project-database-lifecycle.service");
type Usage = typeof import("../../apps/web/src/lib/services/project-database-usage.service");
type Plan = typeof import("../../apps/web/src/lib/services/project-database-plan.service");

const DAY = 24 * 60 * 60 * 1000;
const run = crypto.randomUUID().slice(0, 8);
const server = servers[1] as (typeof servers)[number];
let prisma: typeof import("../../apps/web/src/lib/prisma").prisma;
let services: Services;
let lifecycle: Lifecycle;
let usage: Usage;
let plan: Plan;
let cloud: ReturnType<typeof startCloud>;
const users: string[] = [];

async function account(name: string) {
  const username = `${name}-${run}`;
  const user = await prisma.user.create({
    data: { email: `${username}@example.test`, name, username },
  });
  users.push(user.id);
  return { id: user.id, username };
}

/** Pro with the Database add-on, as Stripe would leave it. */
async function subscribe(userId: string, data: Record<string, unknown> = {}) {
  const tag = `${run}-${userId.slice(0, 8)}`;
  return prisma.billingSubscription.create({
    data: {
      userId,
      stripeCustomerId: `cus_${tag}`,
      stripeSubscriptionId: `sub_${tag}`,
      stripePriceId: "price_pro",
      stripeProductId: "prod_pro",
      planKey: "pro",
      status: "active",
      ...data,
      items: {
        create: {
          stripeSubscriptionItemId: `si_${tag}`,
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
}

async function create(owner: { id: string; username: string }, name: string, development = false) {
  return services.createProjectDatabase(owner.id, { account: owner.username, name, development });
}

const rowOf = (id: string) => prisma.projectDatabase.findUniqueOrThrow({ where: { id } });
const sql = async (id: string, text: string) =>
  runDatabaseQuery(services.loginOf(await rowOf(id)), text);

/** Open the page until it's done, as a person waiting would. */
async function settle(userId: string, id: string) {
  for (let look = 0; look < 12; look += 1) {
    await cloud.idle();
    const { status } = await services.getDatabaseDetail(userId, id);
    if (status !== "moving" && status !== "restoring") return status;
  }
  throw new Error("It never settled");
}

beforeAll(async () => {
  if (!enabled) return;
  process.env.ENVIRONMENT_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  cloud = startCloud(server.version);
  ({ prisma } = await import("../../apps/web/src/lib/prisma"));
  services = await import("../../apps/web/src/lib/services/project-database.service");
  lifecycle = await import("../../apps/web/src/lib/services/project-database-lifecycle.service");
  usage = await import("../../apps/web/src/lib/services/project-database-usage.service");
  plan = await import("../../apps/web/src/lib/services/project-database-plan.service");
});

afterAll(async () => {
  if (!enabled) return;
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await cloud.stop();
});

describe.skipIf(!enabled)("free databases", () => {
  test("two per account, each with its Development side, apart from each other", async () => {
    const owner = await account("free");
    const first = await create(owner, "shop", true);
    expect(first.plan).toBe("free");
    expect(first.siblingId).not.toBeNull();
    await create(owner, "blog");
    await expect(create(owner, "third")).rejects.toThrow("2 free databases");

    await sql(first.id, "create table notes (id int)");
    await expect(sql(first.siblingId ?? "", "select * from notes")).rejects.toThrow(
      "does not exist",
    );
    // The list shows each database once.
    const list = await services.dashboardDatabases(owner.id, owner.username);
    expect(list.map((item) => item.name).sort()).toEqual(["blog", "shop"]);
    expect(await plan.accountDatabaseUsage(owner.username)).toMatchObject({
      databases: 2,
      includedDatabases: 2,
      plan: "free",
    });

    await expect(lifecycle.moveToPaidServer(owner.id, first.id)).rejects.toThrow("add-on");
    // Someone else can do nothing with it.
    const stranger = await account("stranger");
    await expect(lifecycle.resumeDatabase(stranger.id, first.id)).rejects.toThrow("not found");
    await expect(lifecycle.addDevelopmentDatabase(stranger.id, first.id, false)).rejects.toThrow(
      "not found",
    );

    // Deleting Production takes Development with it.
    const development = await rowOf(first.siblingId ?? "");
    await services.deleteProjectDatabase(owner.id, first.id);
    expect(await prisma.projectDatabase.findUnique({ where: { id: development.id } })).toBeNull();
    await expect(runDatabaseQuery(services.loginOf(development), "select 1")).rejects.toThrow();
  });

  test("Development can start with Production's tables, without rows", async () => {
    const owner = await account("tables");
    const made = await create(owner, "shop");
    await sql(made.id, "create table notes (id int primary key); insert into notes values (1)");
    const development = await lifecycle.addDevelopmentDatabase(owner.id, made.id, true);
    expect(await settle(owner.id, development.id)).toBe("ready");
    expect((await sql(development.id, "select count(*) from notes")).rows).toEqual([["0"]]);
    await sql(development.id, "insert into notes values (2)");
    expect((await sql(made.id, "select id from notes")).rows).toEqual([[1]]);
    await expect(lifecycle.addDevelopmentDatabase(owner.id, made.id, false)).rejects.toThrow(
      "already",
    );
  }, 60_000);

  test("unused for 7 days: warned, paused, and resumed with its data", async () => {
    const owner = await account("idle");
    const { id } = await create(owner, "shop");
    await sql(id, "create table notes (id int); insert into notes values (7)");
    const start = Date.now();
    const at = (days: number) => usage.sampleDatabaseUsage(new Date(start + days * DAY));
    const titles = async () =>
      (await prisma.notification.findMany({ where: { userId: owner.id } })).map(
        (item) => item.title,
      );
    await at(0);
    // Used on day 3, so the week starts again.
    await at(2.9);
    await sql(id, "select 1");
    await Bun.sleep(1_200);
    await at(3);
    await at(8);
    expect((await rowOf(id)).status).toBe("ready");
    await at(9.1);
    await at(9.2);
    expect(await titles()).toEqual(["shop will be paused tomorrow"]);
    await at(10);
    expect((await rowOf(id)).status).toBe("paused");
    expect(await titles()).toContain("shop is paused");
    await expect(sql(id, "select 1")).rejects.toThrow("not permitted to log in");

    await lifecycle.resumeDatabase(owner.id, id);
    expect((await sql(id, "select id from notes")).rows).toEqual([[7]]);
  }, 60_000);

  test("paused for a month: kept off the server, and brought back", async () => {
    const owner = await account("archive");
    const { id } = await create(owner, "shop");
    await sql(id, "create table notes (id int); insert into notes values (7)");
    const start = Date.now();
    const at = (days: number) => usage.sampleDatabaseUsage(new Date(start + days * DAY));
    await at(0);
    await at(7.1);
    await at(37.2);
    await cloud.idle();
    await at(37.21);
    const archived = await rowOf(id);
    expect(archived.status).toBe("archived");
    expect(cloud.keys(`paused/${archived.databaseName}/`)).toHaveLength(1);
    await expect(sql(id, "select 1")).rejects.toThrow();

    // A failed start leaves it paused, with its data still kept.
    cloud.failNextJob();
    await lifecycle.resumeDatabase(owner.id, id);
    expect(await settle(owner.id, id)).toBe("paused");
    expect(cloud.keys(`paused/${archived.databaseName}/`)).toHaveLength(1);

    await lifecycle.resumeDatabase(owner.id, id);
    expect(await settle(owner.id, id)).toBe("ready");
    expect((await sql(id, "select id from notes")).rows).toEqual([[7]]);
    expect(cloud.keys(`paused/${archived.databaseName}/`)).toEqual([]);
  }, 90_000);

  test("1 GB is shared with Development, and past it both only read", async () => {
    const owner = await account("full");
    const made = await create(owner, "shop", true);
    await subscribe(owner.id, { entitlementOverrides: { database_storage_mb: 1 } });
    await usage.sampleDatabaseUsage();
    expect((await rowOf(made.id)).readOnlyReason).toBe("storage_limit");
    expect((await rowOf(made.siblingId ?? "")).readOnlyReason).toBe("storage_limit");
  });

  test("with the add-on it moves, data and saved variable included", async () => {
    const owner = await account("mover");
    const project = await prisma.project.create({
      data: { name: "Site", slug: `site-${run}`, ownerId: owner.id },
    });
    const made = await services.createProjectDatabase(owner.id, {
      account: owner.username,
      projectId: project.id,
      name: "shop",
      environmentKey: "DATABASE_URL",
      development: true,
    });
    await sql(made.id, "create table notes (id int); insert into notes values (7)");
    const before = await prisma.environmentVariable.findFirstOrThrow({
      where: { projectId: project.id },
    });
    expect(before.targets.sort()).toEqual(["preview", "production"]);
    await subscribe(owner.id);
    expect((await services.getDatabaseDetail(owner.id, made.id)).canMove).toBe(true);
    await lifecycle.moveToPaidServer(owner.id, made.id);
    expect(await settle(owner.id, made.id)).toBe("ready");
    expect(await settle(owner.id, made.siblingId ?? "")).toBe("ready");
    const moved = await services.getDatabaseDetail(owner.id, made.id);
    expect([moved.plan, moved.canMove]).toEqual(["paid", false]);
    expect((await sql(made.id, "select id from notes")).rows).toEqual([[7]]);
    const after = await prisma.environmentVariable.findFirstOrThrow({
      where: { projectId: project.id },
    });
    expect(after.encryptedValue).not.toBe(before.encryptedValue);
  }, 90_000);
});

describe.skipIf(!enabled)("storage with the add-on", () => {
  test("each database has its own limit; extra is billed once an hour", async () => {
    const owner = await account("payer");
    const subscription = await subscribe(owner.id, {
      // Each side is about 8 MB, so one fits in 10 and two don't.
      entitlementOverrides: { database_storage_mb: 10 },
    });
    const small = await create(owner, "blog");
    const first = await create(owner, "shop", true);
    const now = new Date();
    await usage.sampleDatabaseUsage(now);
    expect((await rowOf(small.id)).readOnlyReason).toBeNull();
    expect((await rowOf(first.id)).readOnlyReason).toBe("storage_limit");
    expect((await rowOf(first.siblingId ?? "")).readOnlyReason).toBe("storage_limit");

    const events = () =>
      prisma.usageEvent.findMany({
        where: { userId: owner.id, metric: "database_extra_storage_mb_hours" },
      });
    expect(await events()).toEqual([]);
    const set = (data: Record<string, unknown>) =>
      prisma.billingSubscription.update({ where: { id: subscription.id }, data });
    await set({ overagesEnabled: true });
    await usage.sampleDatabaseUsage(now);
    await usage.sampleDatabaseUsage(now);
    expect((await rowOf(first.id)).readOnlyReason).toBeNull();
    expect(await events()).toHaveLength(1);
    expect(Number((await events())[0]?.quantity)).toBeGreaterThan(0);

    // At the spending limit it stops, rather than costing more.
    await set({ spendLimitCents: 0 });
    await prisma.usageEvent.deleteMany({ where: { userId: owner.id } });
    await usage.sampleDatabaseUsage(now);
    expect((await rowOf(first.id)).readOnlyReason).toBe("storage_limit");
  });

  test("three databases are included; more are billed, the newest first", async () => {
    const owner = await account("many");
    const subscription = await subscribe(owner.id);
    const made = [];
    for (const name of ["one", "two", "three"]) made.push(await create(owner, name, true));
    await expect(create(owner, "four")).rejects.toThrow("includes 3 databases");
    const set = (data: Record<string, unknown>) =>
      prisma.billingSubscription.update({ where: { id: subscription.id }, data });
    await set({ overagesEnabled: true });
    const fourth = await create(owner, "four");

    const now = new Date();
    await usage.sampleDatabaseUsage(now);
    await usage.sampleDatabaseUsage(now);
    const events = await prisma.usageEvent.findMany({
      where: { userId: owner.id, metric: "database_extra_minutes" },
    });
    expect(events.map((event) => Number(event.quantity))).toEqual([60]);

    // No longer paying for more: that one can still be read.
    await set({ overagesEnabled: false });
    await usage.sampleDatabaseUsage(now);
    expect((await rowOf(fourth.id)).readOnlyReason).toBe("database_limit");
    expect((await rowOf(made[0]?.id ?? "")).readOnlyReason).toBeNull();
  }, 60_000);
});

describe.skipIf(!enabled)("the automatic API", () => {
  test("has its permissions again after the database was away", async () => {
    process.env.MULTIVRS_DATA_API_URL = "http://data.test";
    const api = await import("../../apps/web/src/lib/services/project-database-api.service");
    const owner = await account("apiback");
    const { id } = await create(owner, "shop");
    await sql(id, "create table notes (id int, user_id text)");
    await api.enableDatabaseApi(owner.id, id);
    const mine = { who: "owner", column: "user_id" } as const;
    const nobody = { who: "nobody" } as const;
    const rules = { select: mine, insert: nobody, update: nobody, delete: nobody };
    await api.setDatabaseApiRules(owner.id, id, { table: "notes", open: true, rules });

    const start = Date.now();
    const at = (days: number) => usage.sampleDatabaseUsage(new Date(start + days * DAY));
    await at(0);
    await at(7.1);
    await at(37.2);
    await cloud.idle();
    await at(37.21);
    expect((await rowOf(id)).status).toBe("archived");
    await lifecycle.resumeDatabase(owner.id, id);
    expect(await settle(owner.id, id)).toBe("ready");

    expect((await api.getDatabaseApi(owner.id, id)).tables[0]).toMatchObject({ open: true, rules });
    const { roleName } = await rowOf(id);
    const allowed = await sql(
      id,
      `select has_table_privilege('${roleName}_api', 'notes', 'select'),
              has_table_privilege('${roleName}_api', 'notes', 'truncate')`,
    );
    expect(allowed.rows).toEqual([[true, false]]);
  }, 90_000);
});
