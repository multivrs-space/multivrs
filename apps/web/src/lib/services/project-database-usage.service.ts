import "server-only";
import type { ProjectDatabaseSample } from "@prisma/client";
import type {
  DatabaseMetrics,
  DatabaseMetricsPoint,
  DatabaseMetricsRange,
} from "@/features/dashboard/types/database.types";
import {
  databaseConnections,
  measureServerDatabases,
  type ServerDatabaseUsage,
  setServerDatabaseReadOnly,
  topStatements,
} from "@/lib/databases/postgres-server";
import {
  type DatabaseServer,
  databaseServers,
  serverById,
} from "@/lib/databases/servers";
import { prisma } from "@/lib/prisma";
import {
  billingSubjectOf,
  canEditDatabase,
  databaseAddOnActive,
  databaseStorageLimitBytes,
  findDatabase,
  storageOf,
} from "@/lib/services/project-database.service";

const HOUR_MS = 60 * 60 * 1000;
/** Samples older than this are removed; the longest chart is 7 days. */
const KEEP_SAMPLES_MS = 31 * 24 * HOUR_MS;
const RANGE_HOURS: Record<DatabaseMetricsRange, number> = {
  "24h": 24,
  "7d": 168,
};
export const STORAGE_LIMIT = "storage_limit";
/** The account turned the Database add-on off; its data stays readable. */
export const ADD_ON_OFF = "add_on_off";

function hourOf(date: Date): Date {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

/**
 * Measure every database on every server, keep the reading, and hold each one
 * to its plan: without the Database add-on, or past its storage limit, the
 * database only accepts reads; once that's put right, writes are allowed
 * again. Runs hourly.
 */
export async function sampleDatabaseUsage(now = new Date()) {
  const result = { measured: 0, madeReadOnly: 0, madeWritable: 0, failed: 0 };
  const at = hourOf(now);
  const usage: { server: DatabaseServer; item: ServerDatabaseUsage }[] = [];
  for (const server of databaseServers()) {
    // One server down mustn't stop the others being measured.
    const measured = await measureServerDatabases(server).catch(() => null);
    if (!measured) {
      result.failed += 1;
      continue;
    }
    for (const item of measured) usage.push({ server, item });
  }
  const rows = await prisma.projectDatabase.findMany({
    where: { databaseName: { in: usage.map(({ item }) => item.databaseName) } },
  });
  const byName = new Map(rows.map((row) => [row.databaseName, row]));
  const plans = new Map<
    string,
    Promise<{ addOn: boolean; limit: number | null }>
  >();
  const planOf = (subject: { id: string | null; ownerId: string }) => {
    const key = subject.id ?? `account:${subject.ownerId}`;
    let plan = plans.get(key);
    if (!plan) {
      plan = Promise.all([
        databaseAddOnActive(subject),
        databaseStorageLimitBytes(subject),
      ]).then(([addOn, limit]) => ({ addOn, limit }));
      plans.set(key, plan);
    }
    return plan;
  };

  for (const { server, item } of usage) {
    const row = byName.get(item.databaseName);
    // On the server but not recorded: a restore drill or a half-made database.
    if (!row || row.serverId !== server.id) continue;
    try {
      const { databaseName: _name, ...reading } = item;
      await prisma.$transaction([
        prisma.projectDatabaseSample.upsert({
          where: { databaseId_at: { databaseId: row.id, at } },
          create: { databaseId: row.id, at, ...reading },
          update: reading,
        }),
        prisma.projectDatabase.update({
          where: { id: row.id },
          data: { sizeBytes: item.sizeBytes, measuredAt: now },
        }),
      ]);
      result.measured += 1;

      const { addOn, limit } = await planOf(billingSubjectOf(row));
      const over = limit !== null && item.sizeBytes > BigInt(limit);
      const reason = !addOn ? ADD_ON_OFF : over ? STORAGE_LIMIT : null;
      if (reason === row.readOnlyReason) continue;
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
    } catch {
      result.failed += 1;
    }
  }

  await prisma.projectDatabaseSample.deleteMany({
    where: { at: { lt: new Date(now.getTime() - KEEP_SAMPLES_MS) } },
  });
  return result;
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
    storage: await storageOf(row),
  };
}
