import { afterEach, beforeEach, expect, test } from "bun:test";
import { processRevalidation } from "../../apps/serve-worker/src/serve";
import type { Env } from "../../apps/serve-worker/src/types";

const realFetch = globalThis.fetch;
let read: string[] = [];

beforeEach(() => {
  read = [];
  Object.assign(globalThis, {
    caches: { default: { match: async () => undefined, put: async () => undefined } },
    // The control plane: a preview's address, and the project's production site.
    fetch: async (input: URL) => {
      const { searchParams } = new URL(input);
      if (searchParams.get("hostname")?.startsWith("preview")) {
        return Response.json({
          artifactHash: "hash_preview",
          deploymentId: "dep_preview",
          projectId: "p",
        });
      }
      if (searchParams.get("projectId") === "p") {
        return Response.json({
          artifactHash: "hash_live",
          deploymentId: "dep_live",
          projectId: "p",
        });
      }
      return new Response(null, { status: 404 });
    },
  });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Which build a refresh reads. No build is stored, so it stops right there. */
async function refresh(host: string, deploymentId?: string) {
  const env = {
    ARTIFACTS: { get: async (key: string) => void read.push(key) },
    CONTROL_PLANE_URL: "https://control.test",
  } as unknown as Env;
  const context = { waitUntil: () => undefined } as unknown as ExecutionContext;
  await processRevalidation(
    {
      cacheKey: "k",
      deploymentId,
      lockOwner: "o",
      projectId: "p",
      requestHeaders: [],
      requestUrl: `https://${host}/`,
    },
    env,
    context,
  ).catch(() => undefined);
  return read;
}

test("a preview's page is refreshed from the preview, not production", async () => {
  expect(await refresh("preview-1.multivrs.app", "dep_preview")).toEqual([
    "artifacts/hash_preview/manifest.json",
  ]);
});

test("a site mounted under another address is refreshed from its project", async () => {
  expect(await refresh("mounted-1.multivrs.app", "dep_live")).toEqual([
    "artifacts/hash_live/manifest.json",
  ]);
});

test("a page from a replaced deployment isn't refreshed", async () => {
  expect(await refresh("mounted-2.multivrs.app", "dep_old")).toEqual([]);
});
