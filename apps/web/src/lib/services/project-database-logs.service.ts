import "server-only";
import {
  type FilteredLogEvent,
  FilterLogEventsCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import type {
  DatabaseLogLine,
  DatabaseLogRange,
  DatabaseLogs,
} from "@/features/dashboard/types/database.types";
import { databaseLogStore } from "@/lib/databases/aws";
import { adminRoleName } from "@/lib/databases/postgres-server";
import { serverById } from "@/lib/databases/servers";
import { findDatabase } from "@/lib/services/project-database.service";

const RANGE_MS: Record<DatabaseLogRange, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};
/** Lines shown at most; the newest are kept. */
const MAX_LINES = 300;
/** Lines read at most before giving up on older ones. */
const MAX_SCANNED = 5_000;

/**
 * The server writes each line as
 * `2026-12-15 10:00:00 UTC:10.0.0.1(5432):user@database:[123]:ERROR:  text`.
 */
const LINE =
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \w+:[^:]*:([^@:]*)@([^:]*):\[\d+\]:([A-Z]+):\s+([\s\S]*)$/;

export function parseLogLine(
  event: FilteredLogEvent,
  databaseName: string,
  hiddenUser: string,
): DatabaseLogLine | null {
  const match = LINE.exec(event.message ?? "");
  if (!match) return null;
  const [, user, database, level, message] = match;
  if (database !== databaseName || user === hiddenUser) return null;
  return {
    id: event.eventId ?? `${event.timestamp}-${event.logStreamName}`,
    at: new Date(event.timestamp ?? 0).toISOString(),
    level: level ?? "LOG",
    message: (message ?? "").trimEnd(),
  };
}

/** The server's log lines for one database, newest first. */
export async function databaseLogsOf(
  userId: string,
  databaseId: string,
  range: DatabaseLogRange,
): Promise<DatabaseLogs> {
  const row = await findDatabase(userId, databaseId, "read");
  const server = serverById(row.serverId);
  const store = databaseLogStore(server.logGroup);
  if (!store) return { configured: false, range, lines: [], truncated: false };

  const hiddenUser = adminRoleName(server);
  const lines: DatabaseLogLine[] = [];
  let scanned = 0;
  let nextToken: string | undefined;
  do {
    const page = await store.client.send(
      new FilterLogEventsCommand({
        logGroupName: store.logGroupName,
        // Every line about this database carries "@<name>:".
        filterPattern: `"@${row.databaseName}:"`,
        startTime: Date.now() - RANGE_MS[range],
        nextToken,
      }),
    );
    for (const event of page.events ?? []) {
      const line = parseLogLine(event, row.databaseName, hiddenUser);
      if (line) lines.push(line);
    }
    scanned += page.events?.length ?? 0;
    nextToken = page.nextToken;
  } while (nextToken && scanned < MAX_SCANNED);

  lines.sort((a, b) => b.at.localeCompare(a.at));
  return {
    configured: true,
    range,
    lines: lines.slice(0, MAX_LINES),
    truncated: lines.length > MAX_LINES || Boolean(nextToken),
  };
}
