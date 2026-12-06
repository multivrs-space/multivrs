import { describe, expect, test } from "bun:test";
import type { ControlResolution } from "../../apps/serve-worker/src/control";
import { prewarmsColdStarts, prewarmTarget, warmDue } from "../../apps/serve-worker/src/prewarm";
import type { ArtifactManifest } from "../../apps/serve-worker/src/types";

const manifest = (functions: NonNullable<ArtifactManifest["output"]>["functions"]) =>
  ({ hash: "a".repeat(64), files: [], output: { functions, routes: [] } }) as ArtifactManifest;

describe("pre-warming a deployment's app", () => {
  test("is for deployments that prevent cold starts, under either name", () => {
    const base = {} as ControlResolution;
    expect(prewarmsColdStarts({ ...base, prewarm: true })).toBe(true);
    expect(prewarmsColdStarts({ ...base, alwaysOn: true })).toBe(true);
    expect(prewarmsColdStarts({ ...base, prewarm: false, alwaysOn: true })).toBe(false);
    expect(prewarmsColdStarts(base)).toBe(false);
  });

  test("wakes the first app that runs in a container, never an edge function", () => {
    expect(
      prewarmTarget(
        manifest([
          { name: "middleware", entrypoint: "edge.js", runtime: "edge" },
          { name: "server", entrypoint: "server.mjs", runtime: "bun" },
        ]),
      )?.name,
    ).toBe("server");
    expect(
      prewarmTarget(manifest([{ name: "mw", entrypoint: "edge.js", runtime: "edge" }])),
    ).toBeNull();
    expect(prewarmTarget({ hash: "a".repeat(64), files: [] })).toBeNull();
  });

  test("wakes a deployment at most once a minute", () => {
    const id = `deployment-${crypto.randomUUID()}`;
    expect(warmDue(id, 1_000)).toBe(true);
    expect(warmDue(id, 30_000)).toBe(false);
    expect(warmDue(id, 61_000)).toBe(true);
    expect(warmDue(`${id}-other`, 30_000)).toBe(true);
  });
});
