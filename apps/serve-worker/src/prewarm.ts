import type { ControlResolution } from "./control";
import type { ArtifactManifest, BuildFunction } from "./types";

/** How often one Worker instance may wake the same deployment's app. */
const WARM_EVERY_MS = 60_000;
/** Bounds the memo; the oldest entries go first. */
const MAX_TRACKED = 1_000;

const lastWarm = new Map<string, number>();

/**
 * Production on a paid plan prevents cold starts the serverless way: the app
 * sleeps when idle and is woken as a visitor arrives, so it's up before they
 * reach a server route. `alwaysOn` is the older control plane's name.
 */
export function prewarmsColdStarts(deployment: ControlResolution): boolean {
  return Boolean(deployment.prewarm ?? deployment.alwaysOn);
}

/** The app a page view should wake: the first one that runs in a container. */
export function prewarmTarget(manifest: ArtifactManifest): BuildFunction | null {
  return manifest.output?.functions.find((fn) => fn.runtime !== "edge") ?? null;
}

/** True at most once per `WARM_EVERY_MS` for a deployment, then records it. */
export function warmDue(deploymentId: string, now = Date.now()): boolean {
  const last = lastWarm.get(deploymentId);
  if (last !== undefined && now - last < WARM_EVERY_MS) return false;
  lastWarm.delete(deploymentId);
  lastWarm.set(deploymentId, now);
  if (lastWarm.size > MAX_TRACKED) {
    const oldest = lastWarm.keys().next().value;
    if (oldest !== undefined) lastWarm.delete(oldest);
  }
  return true;
}
