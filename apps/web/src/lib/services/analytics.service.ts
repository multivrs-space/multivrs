import "server-only";
import type {
  AnalyticsPoint,
  AnalyticsRange,
  PlatformAnalytics,
} from "@/features/dashboard/types/analytics.types";
import {
  analyticsConfigured,
  bounceSql,
  breakdown,
  DATASET,
  formatBucket,
  LATENCY_SQL,
  lastDays,
  number,
  pageviewFilter,
  queryAnalytics,
  RANGE_SQL,
  rangeBuckets,
  requestFilter,
  sqlProjectId,
} from "@/lib/services/analytics-engine";

export { getProjectWebVitals } from "@/lib/services/web-vitals.service";

const EMPTY: PlatformAnalytics = {
  averageLatency: 0,
  bandwidthBytes: 0,
  bounceRate: 0,
  countries: [],
  devices: [],
  errorRate: 0,
  paths: [],
  pageviews: 0,
  range: "24h",
  referrers: [],
  requests: 0,
  sessions: 0,
  series: [],
  sources: [],
  state: "unconfigured",
  visitors: 0,
};

/** Countries are returned in full so the map can shade every one of them. */
const COUNTRY_LIMIT = 250;

export async function getProjectAnalytics(
  projectId: string,
  range: AnalyticsRange = "24h",
  includeAttribution = false,
): Promise<PlatformAnalytics> {
  const id = sqlProjectId(projectId);
  if (!analyticsConfigured()) return EMPTY;
  const selected = RANGE_SQL[range];
  const period = lastDays(selected.days);
  const requests = requestFilter(id, period);
  const pages = pageviewFilter(id, period);
  const top = (column: string, filter: string, limit = 8) =>
    `SELECT ${column} label, SUM(_sample_interval) requests FROM ${DATASET} WHERE ${filter} GROUP BY label ORDER BY requests DESC LIMIT ${limit}`;
  try {
    const [
      summaryRows,
      seriesRows,
      pathRows,
      countryRows,
      audienceRows,
      pageSeriesRows,
      referrerRows,
      sourceRows,
      deviceRows,
      bounceRows,
    ] = await Promise.all([
      queryAnalytics(
        `SELECT SUM(_sample_interval) requests, ${LATENCY_SQL}, SUM(if(double1 >= 500, _sample_interval, 0)) errors, SUM(double3 * _sample_interval) bytes FROM ${DATASET} WHERE ${requests}`,
      ),
      queryAnalytics(
        `SELECT ${selected.bucket} bucket, SUM(_sample_interval) requests, ${LATENCY_SQL}, SUM(if(double1 >= 500, _sample_interval, 0)) errors, SUM(double3 * _sample_interval) bytes FROM ${DATASET} WHERE ${requests} GROUP BY bucket ORDER BY bucket`,
      ),
      queryAnalytics(top("blob3", requests)),
      queryAnalytics(top("blob5", requests, COUNTRY_LIMIT)),
      queryAnalytics(
        `SELECT SUM(_sample_interval) pageviews, COUNT(DISTINCT blob6) visitors, COUNT(DISTINCT blob7) sessions FROM ${DATASET} WHERE ${pages}`,
      ),
      queryAnalytics(
        `SELECT ${selected.bucket} bucket, SUM(_sample_interval) pageviews FROM ${DATASET} WHERE ${pages} GROUP BY bucket ORDER BY bucket`,
      ),
      queryAnalytics(top("blob5", `${pages} AND blob5 != ''`)),
      includeAttribution
        ? queryAnalytics(top("blob10", `${pages} AND blob10 != ''`))
        : Promise.resolve([]),
      queryAnalytics(top("blob8", pages)),
      queryAnalytics(bounceSql(pages)),
    ]);
    const summary = summaryRows[0];
    const audience = audienceRows[0];
    const total = number(summary, "requests");
    return {
      averageLatency: Math.round(number(summary, "latency")),
      bandwidthBytes: number(summary, "bytes"),
      bounceRate: number(bounceRows[0], "bounceRate"),
      countries: breakdown(countryRows, "label"),
      devices: breakdown(deviceRows, "label"),
      errorRate: total ? (number(summary, "errors") / total) * 100 : 0,
      pageviews: number(audience, "pageviews"),
      paths: breakdown(pathRows, "label"),
      range,
      referrers: breakdown(referrerRows, "label"),
      requests: total,
      sessions: number(audience, "sessions"),
      series: mergeSeries(seriesRows, pageSeriesRows, range),
      sources: breakdown(sourceRows, "label"),
      state: "ready",
      visitors: number(audience, "visitors"),
    };
  } catch {
    return { ...EMPTY, range, state: "error" };
  }
}

/** Requests and page views side by side for every bucket in the range. */
export function mergeSeries(
  seriesRows: Record<string, unknown>[],
  pageSeriesRows: Record<string, unknown>[],
  range: AnalyticsRange,
  now?: number,
): AnalyticsPoint[] {
  const byBucket = (rows: Record<string, unknown>[]) =>
    new Map(rows.map((row) => [String(row.bucket ?? ""), row]));
  const requests = byBucket(seriesRows);
  const pages = byBucket(pageSeriesRows);
  return rangeBuckets(range, now).map((bucket) => {
    const row = requests.get(bucket);
    return {
      bandwidthBytes: number(row, "bytes"),
      errors: number(row, "errors"),
      label: formatBucket(bucket, range),
      latency: Math.round(number(row, "latency")),
      pageviews: number(pages.get(bucket), "pageviews"),
      requests: number(row, "requests"),
    };
  });
}
