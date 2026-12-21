import "server-only";
import type { ProjectDatabase, ProjectDatabaseSample } from "@prisma/client";
import type {
  DatabaseMetrics,
  DatabaseMetricsPoint,
  DatabaseMetricsRange,
} from "@/features/dashboard/types/database.types";
import {
  databaseConnections,
  dropServerDatabase,
  measureServerDatabases,
  type ServerDatabaseUsage,
  setServerDatabaseReadOnly,
  topStatements,
} from "@/lib/databases/postgres-server";
import {
  databaseServers,
  isFreeServer,
  serverById,
} from "@/lib/databases/servers";
import { prisma } from "@/lib/prisma";
import type { BillingEntitlements } from "@/lib/services/billing-entitlement.service";
import { billHeldExtra } from "@/lib/services/billing-held-usage.service";
import { logWarning } from "@/lib/services/logger.service";
import {
  canEditDatabase,
  findDatabase,
  loginOf,
} from "@/lib/services/project-database.service";
import {
  advanceDatabase,
  pauseIfIdle,
} from "@/lib/services/project-database-lifecycle.service";
import {
  billingSubjectOf,
  type DatabaseSubject,
  databaseEntitlements,
  includedDatabases,
  planOf,
  storageLimitBytes,
  storageOf,
  storagePoolKey,
} from "@/lib/services/project-database-plan.service";

const HOUR_MS = 60 * 60 * 1000;
const MEGABYTE = 1024 * 1024;
/** Samples older than this are removed; the longest chart is 7 days. */
const KEEP_SAMPLES_MS = 31 * 24 * HOUR_MS;
const RANGE_HOURS: Record<DatabaseMetricsRange, number> = {
  "24h": 24,
  "7d": 168,
};
export const STORAGE_LIMIT = "storage_limit";
/** The account turned the Database add-on off; its data stays readable. */
export const ADD_ON_OFF = "add_on_off";
/** One database more than the account's plan includes or it pays for. */
export const DATABASE_LIMIT = "database_limit";

function hourOf(date: Date): Date {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

/** A database's size at this reading, or the last one if its server is down. */
type Measured = { row: ProjectDatabase; bytes: number };

/** One database's environments, and what they're billed under. */
interface Pool {
  entitlements: BillingEntitlements;
  members: Measured[];
}

/** Why a pool's databases may only be read just now, or null. */
async function readOnlyReasonOf(
  { entitlements, members }: Pool,
  first: ProjectDatabase,
  extraDatabases: Set<string>,
  at: Date,
): Promise<string | null> {
  const { context } = entitlements;
  const free = isFreeServer(first.serverId);
  if (!free && planOf(context) === "free") return ADD_ON_OFF;
  const pool = storagePoolKey(first);
  if (extraDatabases.has(pool)) {
    const paid = await billHeldExtra({
      subject: billingSubjectOf(first),
      entitlements,
      metric: "database_extra_minutes",
      quantity: 60,
      key: `${pool}:${at.toISOString()}`,
    });
    if (!paid) return DATABASE_LIMIT;
  }
  const limit = storageLimitBytes(context, first.serverId);
  const bytes = members.reduce((sum, member) => sum + member.bytes, 0);
  if (limit === null || bytes <= limit) return null;
  if (free) return STORAGE_LIMIT;
  const paid = await billHeldExtra({
    subject: billingSubjectOf(first),
    entitlements,
    metric: "database_extra_storage_mb_hours",
    quantity: (bytes - limit) / MEGABYTE,
    key: `${pool}:${at.toISOString()}`,
  });
  return paid ? null : STORAGE_LIMIT;
}

/**
 * The paid databases past what each account's plan includes, the newest
 * ones, by the key their storage goes under.
 */
function databasesPastPlan(pools: Iterable<[string, Pool]>): Set<string> {
  const accounts = new Map<string, { key: string; made: Date; pool: Pool }[]>();
  for (const [key, pool] of pools) {
    const first = pool.members[0]?.row;
    if (!first || isFreeServer(first.serverId)) continue;
    const { scopeKey } = pool.entitlements;
    const made = pool.members.reduce(
      (oldest, { row }) => (row.createdAt < oldest ? row.createdAt : oldest),
      first.createdAt,
    );
    accounts.set(scopeKey, [
      ...(accounts.get(scopeKey) ?? []),
      { key, made, pool },
    ]);
  }
  const extra = new Set<string>();
  for (const databases of accounts.values()) {
    const context = databases[0]?.pool.entitlements.context;
    const included = context ? includedDatabases(context, "paid") : null;
    if (included === null) continue;
    databases.sort((a, b) => a.made.getTime() - b.made.getTime());
    for (const { key } of databases.slice(included)) extra.add(key);
  }
  return extra;
}

/** Measure each server once, though one may stand in for two plans. */
async function measureServers() {
  const byAddress = new Map(
    databaseServers().map((server) => [
      `${server.adminHost}:${server.port}`,
      server,
    ]),
  );
  const usage = new Map<string, ServerDatabaseUsage>();
  let failed = 0;
  for (const server of byAddress.values()) {
    // One server down mustn't stop the others being measured.
    const measured = await measureServerDatabases(server).catch(() => null);
    if (!measured) failed += 1;
    for (const item of measured ?? []) usage.set(item.databaseName, item);
  }
  return { usage, failed };
}

/**
 * Measure every database and hold each to its plan. Past its storage limit,
 * or on a paid server without the add-on, a database only accepts reads;
 * once that's put right, writes are allowed again. Extra databases and storage
 * are billed to accounts that pay for them. Free databases nobody uses are paused, and
 * those on their way somewhere are taken a step further. Runs hourly.
 */
export async function sampleDatabaseUsage(now = new Date()) {
  const result = {
    measured: 0,
    madeReadOnly: 0,
    madeWritable: 0,
    paused: 0,
    failed: 0,
  };
  const at = hourOf(now);
  const { usage, failed } = await measureServers();
  result.failed = failed;
  const rows = await prisma.projectDatabase.findMany();
  const pools = new Map<string, Pool>();
  const plans = new Map<string, Promise<BillingEntitlements>>();
  const entitlementsOf = (subject: DatabaseSubject) => {
    const key = subject.id ?? `account:${subject.ownerId}`;
    const plan = plans.get(key) ?? databaseEntitlements(subject);
    plans.set(key, plan);
    return plan;
  };

  for (const row of rows) {
    const item = usage.get(row.databaseName);
    try {
      if (item && row.status !== "archived") {
        await recordReading(row, item, at, now);
        result.measured += 1;
      }
      const entitlements = await entitlementsOf(billingSubjectOf(row));
      const key = storagePoolKey(row);
      const pool = pools.get(key) ?? { entitlements, members: [] };
      pool.members.push({
        row,
        bytes: Number(item?.sizeBytes ?? row.sizeBytes ?? 0),
      });
      pools.set(key, pool);
    } catch (error) {
      result.failed += 1;
      logWarning("databases.measure_failed", error);
    }
  }

  const extraDatabases = databasesPastPlan(pools);
  for (const pool of pools.values()) {
    const first = pool.members[0]?.row;
    if (!first) continue;
    try {
      const reason = await readOnlyReasonOf(pool, first, extraDatabases, at);
      for (const { row } of pool.members) {
        if (row.status !== "ready" || !usage.has(row.databaseName)) continue;
        if (reason === row.readOnlyReason) continue;
        const server = serverById(row.serverId);
        if (row.readOnlyReason === null) {
          await setServerDatabaseReadOnly(server, row.databaseName, true);
          result.madeReadOnly += 1;
        } else if (reason === null) {
          await setServerDatabaseReadOnly(server, row.databaseName, false);
          result.madeWritable += 1;
        }
        await prisma.projectDatabase.update({
          where: { id: row.id },
          data: { readOnlyReason: reason },
        });
      }
    } catch (error) {
      result.failed += 1;
      logWarning("databases.limit_failed", error);
    }
    for (const { row } of pool.members) {
      try {
        if (row.status !== "ready") {
          await moveAlong(row, usage, now);
        } else if (
          isFreeServer(row.serverId) &&
          planOf(pool.entitlements.context) === "free" &&
          (await pauseIfIdle(
            { ...row, ...activityOf(row, usage.get(row.databaseName), now) },
            now,
          ))
        ) {
          result.paused += 1;
        }
      } catch (error) {
        result.failed += 1;
        logWarning("databases.pause_failed", error);
      }
    }
  }

  await prisma.projectDatabaseSample.deleteMany({
    where: { at: { lt: new Date(now.getTime() - KEEP_SAMPLES_MS) } },
  });
  return result;
}

/** A database on its way somewhere, or one whose removal failed before. */
async function moveAlong(
  row: ProjectDatabase,
  usage: Map<string, ServerDatabaseUsage>,
  now: Date,
) {
  if (row.status === "archived" && usage.has(row.databaseName)) {
    // It may have been resumed since this run started.
    const current = await prisma.projectDatabase.findUnique({
      where: { id: row.id },
      select: { status: true },
    });
    if (current?.status === "archived") await dropServerDatabase(loginOf(row));
  }
  await advanceDatabase(row, now);
}

/**
 * When the database was last used, judged by whether its activity counter
 * moved. A server that's down, or just restarted, counts as used.
 */
function activityOf(
  row: ProjectDatabase,
  item: ServerDatabaseUsage | undefined,
  now: Date,
) {
  if (!item || item.activity !== row.activityCount || !row.lastActiveAt) {
    return {
      lastActiveAt: now,
      activityCount: item?.activity ?? row.activityCount,
    };
  }
  return { lastActiveAt: row.lastActiveAt, activityCount: row.activityCount };
}

async function recordReading(
  row: ProjectDatabase,
  item: ServerDatabaseUsage,
  at: Date,
  now: Date,
) {
  const { databaseName: _name, activity: _activity, ...reading } = item;
  await prisma.$transaction([
    prisma.projectDatabaseSample.upsert({
      where: { databaseId_at: { databaseId: row.id, at } },
      create: { databaseId: row.id, at, ...reading },
      update: reading,
    }),
    prisma.projectDatabase.update({
      where: { id: row.id },
      data: {
        sizeBytes: item.sizeBytes,
        measuredAt: now,
        ...activityOf(row, item, now),
      },
    }),
  ]);
}

/** A running total's growth between two readings; a reset counts from zero. */
function grew(previous: bigint, current: bigint): number {
  return Number(current >= previous ? current - previous : current);
}

/** Hourly points from consecutive samples. */
export function metricsPoints(
  samples: ProjectDatabaseSample[],
): DatabaseMetricsPoint[] {
  const points: DatabaseMetricsPoint[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1];
    const current = samples[index];
    if (!previous || !current) continue;
    const hit = grew(previous.blocksHit, current.blocksHit);
    const read = grew(previous.blocksRead, current.blocksRead);
    points.push({
      at: current.at.toISOString(),
      sizeBytes: Number(current.sizeBytes),
      connections: current.connections,
      commits: grew(previous.commits, current.commits),
      rollbacks: grew(previous.rollbacks, current.rollbacks),
      rowsRead: grew(previous.rowsRead, current.rowsRead),
      rowsWritten:
        grew(previous.rowsInserted, current.rowsInserted) +
        grew(previous.rowsUpdated, current.rowsUpdated) +
        grew(previous.rowsDeleted, current.rowsDeleted),
      deadlocks: grew(previous.deadlocks, current.deadlocks),
      cacheHitRatio: hit + read > 0 ? hit / (hit + read) : null,
    });
  }
  return points;
}

export async function databaseMetricsOf(
  userId: string,
  databaseId: string,
  range: DatabaseMetricsRange,
): Promise<DatabaseMetrics> {
  const row = await findDatabase(userId, databaseId, "read");
  const server = serverById(row.serverId);
  const since = new Date(Date.now() - (RANGE_HOURS[range] + 1) * HOUR_MS);
  const [samples, canEdit, connections] = await Promise.all([
    prisma.projectDatabaseSample.findMany({
      where: { databaseId: row.id, at: { gte: since } },
      orderBy: { at: "asc" },
    }),
    canEditDatabase(userId, row),
    databaseConnections(server, row.databaseName).catch(() => null),
  ]);
  const statements = canEdit
    ? await topStatements(server, row.databaseName).catch(() => null)
    : null;
  return {
    range,
    points: metricsPoints(samples),
    connections,
    statements,
    storage: await storageOf(
      row,
      await databaseEntitlements(billingSubjectOf(row)),
    ),
  };
}
