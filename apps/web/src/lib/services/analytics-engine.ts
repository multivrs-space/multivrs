import "server-only";
import { cacheLife } from "next/cache";
import { z } from "zod";
import type {
  AnalyticsBreakdownItem,
  AnalyticsRange,
} from "@/features/dashboard/types/analytics.types";

/** Cloudflare Analytics Engine plumbing shared by the analytics services. */

const analyticsResponseSchema = z.object({
  data: z.array(z.record(z.string(), z.unknown())),
});
const PROJECT_ID = z.uuid();

export const DATASET = "multivrs_requests";
const QUERY_TIMEOUT_MS = 15_000;

/** Mean response time. Each stored row can stand for many requests. */
export const LATENCY_SQL =
  "SUM(double2 * _sample_interval) / SUM(_sample_interval) latency";

/** Bucket expression and window length in days for each range. */
export const RANGE_SQL: Record<
  AnalyticsRange,
  { bucket: string; days: number }
> = {
  "24h": { bucket: "toStartOfHour(timestamp)", days: 1 },
  "7d": { bucket: "toStartOfDay(timestamp)", days: 7 },
  "30d": { bucket: "toStartOfDay(timestamp)", days: 30 },
};

/**
 * `days` ago as SQL. The store only reads a whole number in the quotes with
 * the unit outside them: `'1' DAY` works, `'1 DAY'` is refused.
 */
function daysAgo(days: number): string {
  return `NOW() - INTERVAL '${days}' DAY`;
}

/** Rows from the last `days` days. */
export function lastDays(days: number): string {
  return `timestamp >= ${daysAgo(days)}`;
}

/** Rows from the `days` days before the last `days` days, for deltas. */
export function daysBefore(days: number): string {
  return `${lastDays(days * 2)} AND timestamp < ${daysAgo(days)}`;
}

export function analyticsConfigured(): boolean {
  return Boolean(
    process.env.CLOUDFLARE_ACCOUNT_ID &&
      process.env.CLOUDFLARE_ANALYTICS_API_TOKEN,
  );
}

/** A project id that is safe to inline into Analytics Engine SQL. */
export function sqlProjectId(projectId: string): string {
  return PROJECT_ID.parse(projectId).replaceAll("'", "''");
}

export async function queryAnalytics(
  sql: string,
): Promise<Record<string, unknown>[]> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 60, expire: 300 });

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_ANALYTICS_API_TOKEN;
  if (!accountId || !token)
    throw new Error("Cloudflare Analytics is not configured");
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`;
  const response = await fetch(endpoint, {
    body: sql,
    headers: { authorization: `Bearer ${token}` },
    method: "POST",
    signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
  }).catch((error: unknown) => {
    console.error("[analytics] query didn't finish:", error, sql.slice(0, 200));
    throw error;
  });
  if (!response.ok) {
    // Analytics Engine explains SQL it can't run in the body; keep the start.
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    // Pages show a short notice, so the reason has to reach the server log.
    console.error(
      `[analytics] query refused (${response.status}): ${detail}`,
      sql.slice(0, 200),
    );
    throw new Error(
      `Cloudflare Analytics returned ${response.status}: ${detail}`,
    );
  }
  return analyticsResponseSchema.parse(await response.json()).data;
}

export function number(
  row: Record<string, unknown> | undefined,
  key: string,
): number {
  const value = row?.[key];
  return typeof value === "number" ? value : Number(value ?? 0);
}

export function breakdown(
  rows: Record<string, unknown>[],
  key: string,
): AnalyticsBreakdownItem[] {
  return rows.map((row) => ({
    label: typeof row[key] === "string" && row[key] ? row[key] : "Unknown",
    requests: number(row, "requests"),
  }));
}

export function formatBucket(value: unknown, range: AnalyticsRange): string {
  const text = String(value ?? "");
  return range === "24h" ? text.slice(11, 16) : text.slice(5, 10);
}

/**
 * Every bucket in the range as the store writes it, oldest first. The store
 * leaves out hours and days with no rows; charts need them as zeros.
 */
export function rangeBuckets(
  range: AnalyticsRange,
  now = Date.now(),
): string[] {
  const step = range === "24h" ? 3_600_000 : 86_400_000;
  const first = Math.floor((now - RANGE_SQL[range].days * 86_400_000) / step);
  const last = Math.floor(now / step);
  return Array.from({ length: last - first + 1 }, (_, index) =>
    new Date((first + index) * step)
      .toISOString()
      .slice(0, 19)
      .replace("T", " "),
  );
}

/** Request rows are logged with the HTTP method or the generic `request` kind. */
export function requestFilter(id: string, period: string): string {
  return `index1 = '${id}' AND (blob4 = 'request' OR blob4 IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')) AND ${period}`;
}

export function pageviewFilter(id: string, period: string): string {
  return `index1 = '${id}' AND blob4 = 'pageview' AND ${period}`;
}

/** Share of sessions with a single pageview, as a percentage. */
export function bounceSql(pageFilter: string): string {
  return `SELECT 100 * SUM(if(pageviews = 1, 1, 0)) / if(COUNT() > 0, COUNT(), 1) bounceRate FROM (SELECT blob7, SUM(_sample_interval) pageviews FROM ${DATASET} WHERE ${pageFilter} GROUP BY blob7)`;
}
