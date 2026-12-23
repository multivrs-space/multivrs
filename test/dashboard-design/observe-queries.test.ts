import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { namesError } from "../../apps/web/src/features/dashboard/lib/error-issues";

mock.module("next/cache", () => ({ cacheLife() {}, cacheTag() {} }));

const PROJECT = "8cb4a798-1920-4dcd-bfed-30331c9dc87c";
const RANGES = ["24h", "7d", "30d"] as const;
const realFetch = globalThis.fetch;
const realError = console.error;
const realEnv = {
  account: process.env.CLOUDFLARE_ACCOUNT_ID,
  token: process.env.CLOUDFLARE_ANALYTICS_API_TOKEN,
};
const queries: string[] = [];
let refuse: string | null = null;
let logged: string[] = [];

// Answers like the store: refuses the interval form it doesn't read.
beforeAll(() => {
  process.env.CLOUDFLARE_ACCOUNT_ID = "test-account";
  process.env.CLOUDFLARE_ANALYTICS_API_TOKEN = "test-token";
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const sql = String(init?.body ?? "");
    queries.push(sql);
    const bad = /INTERVAL (?!'\d+' (?:MINUTE|HOUR|DAY)\b)/.exec(sql);
    if (bad || (refuse && sql.includes(refuse)))
      return new Response("Input was invalid: unsupported INTERVAL", { status: 422 });
    return Response.json({ data: [] });
  }) as typeof fetch;
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "));
  };
});

afterAll(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  restore("CLOUDFLARE_ACCOUNT_ID", realEnv.account);
  restore("CLOUDFLARE_ANALYTICS_API_TOKEN", realEnv.token);
});

beforeEach(() => {
  queries.length = 0;
  logged = [];
  refuse = null;
});

const services = "../../apps/web/src/lib/services";

describe("Observe queries", () => {
  test("every range is a form the store reads, on every page", async () => {
    const { getProjectAnalytics } = await import(`${services}/analytics.service`);
    const { getProductAnalytics } = await import(`${services}/product-analytics.service`);
    const { getProjectWebVitals } = await import(`${services}/web-vitals.service`);
    const { getAnalyticsAudience } = await import(`${services}/analytics-audience.service`);
    const { getPreviousAnalyticsTotals } = await import(`${services}/analytics-comparison.service`);
    const { listRequestLogs } = await import(`${services}/request-log.service`);
    for (const range of RANGES) {
      expect((await getProjectAnalytics(PROJECT, range, true)).state).toBe("ready");
      expect((await getProductAnalytics([PROJECT], range)).state).toBe("ready");
      expect((await getProjectWebVitals(PROJECT, range)).state).toBe("ready");
      expect((await getAnalyticsAudience(PROJECT, range)).failed).toBeUndefined();
      expect(await getPreviousAnalyticsTotals(PROJECT, range)).not.toBeNull();
    }
    expect(await listRequestLogs([PROJECT])).toEqual([]);
    expect(queries.length).toBeGreaterThan(60);
    expect(logged).toEqual([]);
  });

  test("the comparison covers the same length of time just before", async () => {
    const { daysBefore } = await import(`${services}/analytics-engine`);
    expect(daysBefore(7)).toBe(
      "timestamp >= NOW() - INTERVAL '14' DAY AND timestamp < NOW() - INTERVAL '7' DAY",
    );
  });

  test("a refused query is an error on the page and a reason in the log", async () => {
    const { getProjectAnalytics } = await import(`${services}/analytics.service`);
    const { getAnalyticsAudience } = await import(`${services}/analytics-audience.service`);
    refuse = "blob9";
    expect((await getAnalyticsAudience(PROJECT, "24h")).failed).toBe(true);
    refuse = "blob3";
    expect((await getProjectAnalytics(PROJECT, "24h")).state).toBe("error");
    expect(logged.some((line) => line.includes("unsupported INTERVAL"))).toBe(true);
    expect(logged.join("")).not.toContain("test-token");
  });
});

describe("Observe charts", () => {
  const now = Date.UTC(2026, 11, 22, 23, 10);

  test("quiet days and hours are zeros, not missing", async () => {
    const { rangeBuckets } = await import(`${services}/analytics-engine`);
    expect(rangeBuckets("7d", now)[0]).toBe("2026-12-15 00:00:00");
    expect(rangeBuckets("7d", now).at(-1)).toBe("2026-12-22 00:00:00");
    expect(rangeBuckets("7d", now)).toHaveLength(8);
    expect(rangeBuckets("24h", now)[0]).toBe("2026-12-21 23:00:00");
    expect(rangeBuckets("24h", now)).toHaveLength(25);
  });

  test("requests and page views land in their own bucket", async () => {
    const { mergeSeries } = await import(`${services}/analytics.service`);
    const series = mergeSeries(
      [{ bucket: "2026-12-20 00:00:00", requests: "40", latency: 12.4, errors: "1", bytes: "9" }],
      [{ bucket: "2026-12-21 00:00:00", pageviews: "3" }],
      "7d",
      now,
    );
    const at = (label: string) => series.find((point: { label: string }) => point.label === label);
    expect(at("12-20")).toMatchObject({ requests: 40, latency: 12, pageviews: 0 });
    expect(at("12-21")).toMatchObject({ requests: 0, pageviews: 3 });
    expect(at("12-18")).toMatchObject({ requests: 0, pageviews: 0 });
  });
});

describe("error lines", () => {
  test("a crash counts once, not once per line", () => {
    const crash = [
      "[app] GET /api/pay failed: 10747 | `);if(f===-1){return}",
      '10748 | throw new PaymentError("declined")',
      "^",
      "PaymentError: Card was declined",
      'code: "EDECLINED",',
      "errno: 0,",
      "at pay (/runtime/app/server.mjs:10752:195802)",
      "at native:11:43",
      "at async Promise.all (index 0)",
      "Bun v1.3.5 (Linux x64 baseline)",
      "note: missing sourcemaps for /runtime/app/server.mjs",
      "}",
    ];
    expect(crash.filter(namesError)).toEqual(["PaymentError: Card was declined"]);
  });

  test("a crash stored whole is kept, though it starts with source", () => {
    const crash = [
      '10748 | throw new PaymentError("declined")',
      "              ^",
      "PaymentError: Card was declined",
      "      at pay (/runtime/app/server.mjs:10752:195802)",
    ].join("\n");
    expect(namesError(crash)).toBe(true);
    expect(namesError(`[app] GET /api/pay failed: ${crash}`)).toBe(true);
  });

  test("ordinary error messages are kept", () => {
    for (const line of [
      "at capacity, try later",
      "code: something went wrong",
      "error: Failed to start server. Is port 8080 in use?",
      "[app] POST /monitoring failed: error: Unable to connect",
      "Payment failed: 3 retries",
    ])
      expect(namesError(line), line).toBe(true);
  });
});
