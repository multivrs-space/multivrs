import { beforeEach, describe, expect, test } from "bun:test";
import { serveFunctionWithCache } from "../../apps/serve-worker/src/cache";
import type { ControlResolution } from "../../apps/serve-worker/src/control";
import type { Env, RevalidationMessage } from "../../apps/serve-worker/src/types";

type Config = Parameters<typeof serveFunctionWithCache>[4];
const config = { cacheTagVersions: {} } as unknown as Config;
const deployment = {
  cacheMode: "smart",
  cacheVersion: "1",
  defaultRevalidate: 3600,
  deploymentId: "dep_1",
  projectId: "proj_1",
  staleWindow: 86_400,
} as unknown as ControlResolution;
const PUBLIC = { "cache-control": "public, s-maxage=60, stale-while-revalidate" };

/** R2's rule: a stream is refused unless its length is known up front. */
function site() {
  const stored = new Map<string, { body: string; customMetadata: Record<string, string> }>();
  const queued: RevalidationMessage[] = [];
  const env = {
    CONTENT: {
      async get(key: string) {
        const object = stored.get(key);
        return object ? { ...object, body: new Response(object.body).body } : null;
      },
      async put(
        key: string,
        body: Blob | ReadableStream,
        options: { customMetadata: Record<string, string> },
      ) {
        if (body instanceof ReadableStream) {
          throw new TypeError("Provided readable stream must have a known length");
        }
        stored.set(key, { body: await body.text(), customMetadata: options.customMetadata });
      },
    },
    REVALIDATION_QUEUE: { send: async (message: RevalidationMessage) => queued.push(message) },
  } as unknown as Env;
  let renders = 0;
  async function visit(headers: Record<string, string>, page: () => Response, path = "/") {
    const pending: Promise<unknown>[] = [];
    const context = { waitUntil: (p: Promise<unknown>) => pending.push(p) };
    const response = await serveFunctionWithCache(
      new Request(`https://site.test${path}`, { headers }),
      env,
      context as unknown as ExecutionContext,
      deployment,
      config,
      {
        generate: async () => {
          renders += 1;
          return page();
        },
      },
    );
    const body = await response.text();
    await Promise.all(pending);
    return { body, cache: response.headers.get("x-multivrs-cache") };
  }
  return { queued, stored, visit, renders: () => renders };
}

function streamed(text: string, headers: Record<string, string> = PUBLIC): Response {
  const body = new ReadableStream({
    start(controller) {
      for (const part of text.split(" ")) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
  return new Response(body, { headers });
}

const marked = new Set<string>();
beforeEach(() => {
  marked.clear();
  Object.assign(globalThis, {
    caches: {
      default: {
        match: async (request: Request) =>
          marked.has(request.url) ? new Response("1") : undefined,
        put: async (request: Request) => void marked.add(request.url),
      },
    },
  });
});

describe("rendered page cache", () => {
  test("stores a streamed page, so the next visitor doesn't need the app", async () => {
    const { visit, renders } = site();
    expect(await visit({}, () => streamed("hello world"))).toEqual({
      body: "helloworld",
      cache: "MISS",
    });
    expect(await visit({}, () => streamed("again"))).toEqual({ body: "helloworld", cache: "HIT" });
    expect(renders()).toBe(1);
  });

  test("answers from an old copy and refreshes that deployment's page behind it", async () => {
    const { queued, stored, visit, renders } = site();
    await visit({ "x-swift-rust-nav": "1" }, () => streamed("old"));
    for (const object of stored.values()) {
      const meta = JSON.parse(object.customMetadata.cache ?? "{}");
      object.customMetadata.cache = JSON.stringify({ ...meta, freshUntil: Date.now() - 1 });
    }
    const later = await visit({ "x-swift-rust-nav": "1" }, () => streamed("new"));
    expect(later).toEqual({ body: "old", cache: "STALE" });
    expect(renders()).toBe(1);
    expect(queued[0]).toMatchObject({ deploymentId: "dep_1", projectId: "proj_1" });
    expect(queued[0]?.requestHeaders).toContainEqual(["x-swift-rust-nav", "1"]);
  });

  test("keeps in-page navigation apart from full pages", async () => {
    const { visit } = site();
    await visit({}, () => streamed("full"));
    expect((await visit({ rsc: "1" }, () => streamed("fragment"))).body).toBe("fragment");
    expect((await visit({}, () => streamed("unused"))).body).toBe("full");
  });

  test.each([
    ["sets a cookie", { ...PUBLIC, "set-cookie": "session=abc" }],
    ["varies by cookie", { ...PUBLIC, vary: "Accept, Cookie" }],
    ["varies by everything", { ...PUBLIC, vary: "*" }],
    ["is private", { "cache-control": "private, no-store" }],
  ])("never stores a page that %s", async (name, headers) => {
    const { stored, visit } = site();
    await visit({}, () => streamed("one visitor's", headers), `/${encodeURIComponent(name)}`);
    expect(stored.size).toBe(0);
  });

  test("signed requests skip the cache", async () => {
    const { stored, visit } = site();
    await visit({ authorization: "Bearer a" }, () => streamed("mine"));
    expect(stored.size).toBe(0);
  });

  test("serves a page too large to store, whole", async () => {
    const { stored, visit } = site();
    const large = "x".repeat(11 * 1024 * 1024);
    expect((await visit({}, () => streamed(large))).body.length).toBe(large.length);
    expect(stored.size).toBe(0);
  });
});
