import { describe, expect, test } from "bun:test";
import {
  type AwakeMark,
  CONTAINER_MEMORY_MIB,
  closeAwake,
  openAwake,
  RECORD_EVERY_MS,
  SLEEP_AFTER_SECONDS,
  visitAwake,
} from "../../apps/compute-worker/src/awake-usage";

function dataset() {
  const points: AnalyticsEngineDataPoint[] = [];
  return {
    points,
    writeDataPoint: (point?: AnalyticsEngineDataPoint) => point && points.push(point),
  };
}

const MINUTE = 60_000;

describe("container memory billing", () => {
  test("bills the memory the site containers actually have", async () => {
    const config = await Bun.file(
      new URL("../../apps/compute-worker/wrangler.toml", import.meta.url),
    ).text();
    const size = /^\s*instance_type\s*=\s*"([^"]+)"/m.exec(config)?.[1] ?? "";
    // Cloudflare's published memory for each size, in MiB.
    const memory: Record<string, number> = { lite: 256, basic: 1024, "standard-1": 4096 };
    expect(memory[size]).toBe(CONTAINER_MEMORY_MIB);
  });

  test("one visit bills until the app goes to sleep", () => {
    const usage = dataset();
    const mark = openAwake("project_1", "bun", 0);
    closeAwake(usage, mark, SLEEP_AFTER_SECONDS * 1_000);
    expect(usage.points).toEqual([
      {
        blobs: ["function_memory_mb_ms", "bun"],
        doubles: [3 * MINUTE * CONTAINER_MEMORY_MIB],
        indexes: ["project_1"],
      },
    ]);
  });

  test("a long visit is written as it goes, never twice", () => {
    const usage = dataset();
    let mark: AwakeMark = openAwake("project_1", "node", 0);
    mark = visitAwake(usage, mark, 30_000);
    expect(usage.points).toHaveLength(0);
    mark = visitAwake(usage, mark, RECORD_EVERY_MS + 5_000);
    mark = visitAwake(usage, mark, 2 * MINUTE);
    closeAwake(usage, mark, 5 * MINUTE);
    const billedMs = usage.points.reduce((sum, point) => sum + (point.doubles?.[0] ?? 0), 0);
    expect(billedMs).toBe(5 * MINUTE * CONTAINER_MEMORY_MIB);
  });

  test("a stop noticed late doesn't bill the time asleep", () => {
    const usage = dataset();
    const mark = openAwake("project_1", "python", 0);
    closeAwake(usage, mark, 24 * 60 * MINUTE);
    expect(usage.points[0]?.doubles?.[0]).toBe(
      (SLEEP_AFTER_SECONDS * 1_000 + MINUTE) * CONTAINER_MEMORY_MIB,
    );
  });
});
