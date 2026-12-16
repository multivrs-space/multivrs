import "server-only";
import { NotFoundError } from "@multivrs/error-utils";
import type { DatabaseSavedQuery } from "@/features/dashboard/types/database.types";
import { prisma } from "@/lib/prisma";

/**
 * The SQL editor's saved queries and history, one person's at a time. A
 * saved query has a name; a history entry is a run without one.
 */

/** How many runs a person's history keeps for one database. */
const HISTORY_SIZE = 100;

type QueryRow = {
  id: string;
  name: string | null;
  sql: string;
  succeeded: boolean | null;
  durationMs: number | null;
  updatedAt: Date;
};

function toSaved(row: QueryRow): DatabaseSavedQuery {
  return {
    id: row.id,
    name: row.name,
    sql: row.sql,
    succeeded: row.succeeded,
    durationMs: row.durationMs,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Keep a run, then trim the person's history to its size. Never throws. */
export async function recordQueryRun(
  userId: string,
  databaseId: string,
  sql: string,
  succeeded: boolean,
  durationMs: number,
) {
  try {
    await prisma.projectDatabaseQuery.create({
      data: { databaseId, userId, sql, succeeded, durationMs },
    });
    const stale = await prisma.projectDatabaseQuery.findMany({
      where: { databaseId, userId, name: null },
      orderBy: { updatedAt: "desc" },
      skip: HISTORY_SIZE,
      select: { id: true },
    });
    if (stale.length) {
      await prisma.projectDatabaseQuery.deleteMany({
        where: { id: { in: stale.map((row) => row.id) } },
      });
    }
  } catch {
    // History is a convenience; a failed write must not fail the query.
  }
}

/** The person's saved queries (by name) and recent runs (newest first). */
export async function databaseQueries(userId: string, databaseId: string) {
  const rows = await prisma.projectDatabaseQuery.findMany({
    where: { databaseId, userId },
    orderBy: { updatedAt: "desc" },
    take: 300,
  });
  return {
    saved: rows
      .filter((row) => row.name !== null)
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""))
      .map(toSaved),
    history: rows.filter((row) => row.name === null).map(toSaved),
  };
}

/** Save a new query, or change one the person saved before. */
export async function saveDatabaseQuery(
  userId: string,
  databaseId: string,
  input: { id?: string | null; name: string; sql: string },
) {
  if (input.id) {
    const existing = await prisma.projectDatabaseQuery.findFirst({
      where: { id: input.id, databaseId, userId, name: { not: null } },
      select: { id: true },
    });
    if (!existing) throw new NotFoundError("Query not found");
    return toSaved(
      await prisma.projectDatabaseQuery.update({
        where: { id: existing.id },
        data: { name: input.name, sql: input.sql },
      }),
    );
  }
  return toSaved(
    await prisma.projectDatabaseQuery.create({
      data: { databaseId, userId, name: input.name, sql: input.sql },
    }),
  );
}

export async function deleteDatabaseQuery(
  userId: string,
  databaseId: string,
  queryId: string,
) {
  const { count } = await prisma.projectDatabaseQuery.deleteMany({
    where: { id: queryId, databaseId, userId },
  });
  if (!count) throw new NotFoundError("Query not found");
}
