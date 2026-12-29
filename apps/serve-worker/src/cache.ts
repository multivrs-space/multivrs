import type { RuntimeProjectConfig } from "@multivrs/routing-utils";
import type { ControlResolution } from "./control";
import type { Env, RevalidationMessage } from "./types";
import { knownUncacheable, rememberUncacheable } from "./uncacheable";
import { recordUsage } from "./usage";

interface CachedMetadata {
  createdAt: number;
  freshUntil: number;
  headers: Record<string, string>;
  status: number;
  staleUntil: number;
  tags: string[];
  tagVersions: Record<string, string>;
}

interface CachePolicy {
  freshSeconds: number;
  staleSeconds: number;
  tags: string[];
}

/** Request headers that pick which copy of a page a visitor gets. */
const VARIANT_HEADERS = ["accept", "accept-language"];
/**
 * Set by a framework's own in-page navigation, which may fetch a fragment from
 * the page's own URL. Part of the key only when sent.
 */
const NAVIGATION_HEADERS = [
  "next-router-prefetch",
  "next-router-segment-prefetch",
  "next-router-state-tree",
  "next-url",
  "rsc",
  "x-swift-rust-loading",
  "x-swift-rust-nav",
];
const KEYED_HEADERS = new Set([...VARIANT_HEADERS, ...NAVIGATION_HEADERS, "accept-encoding"]);
/** Larger pages are served but not stored: storing holds the page in memory. */
const MAX_STORED_BYTES = 10 * 1024 * 1024;

export interface CacheGeneration {
  generate(): Promise<Response>;
}

function parseSeconds(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
}

function directive(header: string, name: string): number | null {
  const match = header.match(new RegExp(`(?:^|,)\\s*${name}=(?:"([0-9]+)"|([0-9]+))`, "i"));
  return parseSeconds(match?.[1] ?? match?.[2] ?? null);
}

function policy(response: Response, deployment: ControlResolution): CachePolicy | null {
  if (response.status !== 200) return null;
  const cacheControl = response.headers.get("cache-control") ?? "";
  if (/\b(?:private|no-store)\b/i.test(cacheControl)) return null;
  // One visitor's cookie, or a page that differs by something not in the key.
  if (response.headers.has("set-cookie") || !variesByKeyOnly(response)) return null;
  const explicit = parseSeconds(response.headers.get("x-multivrs-revalidate"));
  const sMaxAge = directive(cacheControl, "s-maxage");
  const frameworkCache = response.headers.has("x-nextjs-cache");
  if (
    deployment.cacheMode === "smart" &&
    explicit === null &&
    sMaxAge === null &&
    !frameworkCache &&
    !/\bpublic\b/i.test(cacheControl)
  ) {
    return null;
  }
  const freshSeconds = explicit ?? sMaxAge ?? deployment.defaultRevalidate;
  const staleSeconds = directive(cacheControl, "stale-while-revalidate") ?? deployment.staleWindow;
  const tags = (response.headers.get("x-multivrs-cache-tags") ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 32);
  return { freshSeconds, staleSeconds, tags };
}

function variesByKeyOnly(response: Response): boolean {
  return (response.headers.get("vary") ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .every((name) => !name || KEYED_HEADERS.has(name));
}

/**
 * The whole page, or null when it's too large to store. R2 only accepts
 * bodies whose length is known, and a rendered page is a stream without one.
 */
async function readPage(body: ReadableStream<Uint8Array>): Promise<Blob | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    size += value.byteLength;
    if (size > MAX_STORED_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

function responseHeaders(response: Response): Record<string, string> {
  const allowed = [
    "cache-control",
    "content-language",
    "content-type",
    "etag",
    "last-modified",
    "vary",
  ];
  return Object.fromEntries(
    allowed.flatMap((name) => {
      const value = response.headers.get(name);
      return value ? [[name, value] as const] : [];
    }),
  );
}

function cleanResponse(response: Response, cacheStatus: string): Response {
  const headers = new Headers(response.headers);
  for (const name of [...headers.keys()]) {
    if (name.startsWith("x-multivrs-cache-") || name === "x-multivrs-revalidate") {
      headers.delete(name);
    }
  }
  headers.set("x-multivrs-cache", cacheStatus);
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function functionCacheKey(
  request: Request,
  deployment: ControlResolution,
): Promise<string> {
  const url = new URL(request.url);
  const vary = VARIANT_HEADERS.map((name) => request.headers.get(name) ?? "");
  for (const name of NAVIGATION_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) vary.push(`${name}=${value}`);
  }
  return `isr/${deployment.projectId}/${deployment.cacheVersion}/${await digest(
    `${deployment.deploymentId}:${url.pathname}${url.search}:${vary.join(":")}`,
  )}`;
}

function metadata(object: R2ObjectBody): CachedMetadata | null {
  const raw = object.customMetadata?.cache;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CachedMetadata;
    return Number.isFinite(parsed.freshUntil) && Number.isFinite(parsed.staleUntil) ? parsed : null;
  } catch {
    return null;
  }
}

function tagsCurrent(meta: CachedMetadata, config: RuntimeProjectConfig): boolean {
  return meta.tags.every(
    (tag) => (config.cacheTagVersions[tag] ?? "0") === (meta.tagVersions[tag] ?? "0"),
  );
}

async function readCache(
  env: Env,
  cacheKey: string,
  config: RuntimeProjectConfig,
): Promise<{ response: Response; state: "fresh" | "stale" } | null> {
  const object = await env.CONTENT?.get(cacheKey);
  if (!object?.body) return null;
  const meta = metadata(object);
  if (!meta || !tagsCurrent(meta, config) || meta.staleUntil < Date.now()) return null;
  const headers = new Headers(meta.headers);
  headers.set("age", String(Math.max(0, Math.floor((Date.now() - meta.createdAt) / 1000))));
  const state = meta.freshUntil >= Date.now() ? "fresh" : "stale";
  return {
    response: new Response(object.body, { headers, status: meta.status }),
    state,
  };
}

async function acquire(env: Env, cacheKey: string, owner: string): Promise<boolean> {
  if (!env.CACHE_COORDINATOR) return true;
  return env.CACHE_COORDINATOR.getByName(cacheKey).tryAcquire(owner, 60_000);
}

export async function releaseCacheLock(env: Env, cacheKey: string, owner: string): Promise<void> {
  if (!env.CACHE_COORDINATOR) return;
  await env.CACHE_COORDINATOR.getByName(cacheKey).release(owner);
}

export async function storeGeneratedResponse(
  env: Env,
  deployment: ControlResolution,
  config: RuntimeProjectConfig,
  cacheKey: string,
  response: Response,
): Promise<boolean> {
  if (!env.CONTENT || !response.body) return false;
  const selected = policy(response, deployment);
  if (!selected) return false;
  const page = await readPage(response.body);
  if (!page) return false;
  const createdAt = Date.now();
  const meta: CachedMetadata = {
    createdAt,
    freshUntil: createdAt + selected.freshSeconds * 1000,
    headers: responseHeaders(response),
    staleUntil: createdAt + (selected.freshSeconds + selected.staleSeconds) * 1000,
    status: response.status,
    tags: selected.tags,
    tagVersions: Object.fromEntries(
      selected.tags.map((tag) => [tag, config.cacheTagVersions[tag] ?? "0"]),
    ),
  };
  await env.CONTENT.put(cacheKey, page, {
    customMetadata: { cache: JSON.stringify(meta) },
    httpMetadata: { contentType: response.headers.get("content-type") ?? undefined },
  });
  recordUsage(env, deployment.projectId, "isr_writes");
  return true;
}

function forwardedHeaders(request: Request): Array<[string, string]> {
  return [...VARIANT_HEADERS, ...NAVIGATION_HEADERS, "user-agent"].flatMap((name) => {
    const value = request.headers.get(name);
    return value ? [[name, value] as [string, string]] : [];
  });
}

async function queueRevalidation(
  request: Request,
  env: Env,
  cacheKey: string,
  deployment: ControlResolution,
  lockOwner: string,
): Promise<boolean> {
  if (!env.REVALIDATION_QUEUE) return false;
  const message: RevalidationMessage = {
    cacheKey,
    deploymentId: deployment.deploymentId,
    lockOwner,
    projectId: deployment.projectId,
    requestHeaders: forwardedHeaders(request),
    requestUrl: request.url,
  };
  await env.REVALIDATION_QUEUE.send(message);
  return true;
}

export async function serveFunctionWithCache(
  request: Request,
  env: Env,
  context: ExecutionContext,
  deployment: ControlResolution,
  config: RuntimeProjectConfig,
  generation: CacheGeneration,
): Promise<Response> {
  if (
    request.method !== "GET" ||
    request.headers.has("authorization") ||
    deployment.cacheMode === "bypass" ||
    !env.CONTENT
  ) {
    return generation.generate();
  }
  const cacheKey = await functionCacheKey(request, deployment);
  if (await knownUncacheable(cacheKey)) {
    return cleanResponse(await generation.generate(), "BYPASS");
  }
  const cached = await readCache(env, cacheKey, config);
  if (cached?.state === "fresh") {
    recordUsage(env, deployment.projectId, "isr_reads");
    return cleanResponse(cached.response, "HIT");
  }
  const owner = crypto.randomUUID();
  if (cached) {
    const acquired = await acquire(env, cacheKey, owner);
    recordUsage(env, deployment.projectId, "isr_reads");
    if (acquired) {
      context.waitUntil(
        queueRevalidation(request, env, cacheKey, deployment, owner).then(async (queued) => {
          if (queued) return;
          try {
            const response = await generation.generate();
            await storeGeneratedResponse(env, deployment, config, cacheKey, response);
          } finally {
            await releaseCacheLock(env, cacheKey, owner);
          }
        }),
      );
    }
    return cleanResponse(cached.response, "STALE");
  }
  // Nothing stored: render now, taking the lock alongside (it only guards the store).
  const [response, acquired] = await Promise.all([
    generation.generate(),
    acquire(env, cacheKey, owner).catch(() => false),
  ]);
  if (!policy(response, deployment)) {
    rememberUncacheable(cacheKey, (promise) => context.waitUntil(promise));
    if (acquired) context.waitUntil(releaseCacheLock(env, cacheKey, owner));
    return cleanResponse(response, "MISS");
  }
  if (acquired) {
    context.waitUntil(
      storeGeneratedResponse(env, deployment, config, cacheKey, response.clone()).finally(() =>
        releaseCacheLock(env, cacheKey, owner),
      ),
    );
  }
  return cleanResponse(response, "MISS");
}
