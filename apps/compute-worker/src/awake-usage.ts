/**
 * Memory a site's app has while its container is awake: that of the
 * `instance_type` in wrangler.toml (a test keeps the two equal).
 */
export const CONTAINER_MEMORY_MIB = 1024;
/** An app with no visits for this long goes to sleep. */
export const SLEEP_AFTER_SECONDS = 180;
/** A running app's awake time is written at least this often. */
export const RECORD_EVERY_MS = 60_000;
/**
 * An app is awake until `SLEEP_AFTER_SECONDS` pass with no visits, plus the
 * time the stop itself takes. A stop noticed later never bills past this.
 */
const AWAKE_AFTER_LAST_VISIT_MS = (SLEEP_AFTER_SECONDS + 60) * 1_000;

/** Awake time not yet written: `since` when it began, `seen` the last visit. */
export interface AwakeMark {
  projectId: string;
  runtime: string;
  since: number;
  seen: number;
}

type UsageDataset = Pick<AnalyticsEngineDataset, "writeDataPoint">;

export function openAwake(projectId: string, runtime: string, now: number): AwakeMark {
  return { projectId, runtime, since: now, seen: now };
}

/**
 * A visit to an awake app. Writes the time since the last record once one
 * is due, and returns the mark to keep.
 */
export function visitAwake(
  dataset: UsageDataset | undefined,
  mark: AwakeMark,
  now: number,
): AwakeMark {
  if (now - mark.since < RECORD_EVERY_MS) return { ...mark, seen: now };
  writeAwake(dataset, mark, now);
  return { ...mark, since: now, seen: now };
}

/** The app went to sleep: writes its remaining awake time. */
export function closeAwake(dataset: UsageDataset | undefined, mark: AwakeMark, now: number): void {
  writeAwake(dataset, mark, Math.min(now, mark.seen + AWAKE_AFTER_LAST_VISIT_MS));
}

/** Memory held from `mark.since` to `until`, in the MiB-ms that `function_memory_mb_ms` bills. */
function writeAwake(dataset: UsageDataset | undefined, mark: AwakeMark, until: number): void {
  const awakeMs = until - mark.since;
  if (!dataset || awakeMs <= 0) return;
  dataset.writeDataPoint({
    blobs: ["function_memory_mb_ms", mark.runtime],
    doubles: [awakeMs * CONTAINER_MEMORY_MIB],
    indexes: [mark.projectId],
  });
}
