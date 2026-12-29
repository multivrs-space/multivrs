import {
  RUNTIME_ORIGIN_HEADER,
  runtimeOriginKey,
  runtimeScriptName,
} from "@multivrs/client/runtime-worker";
import { collectAnalyticsEvent } from "./analytics-events";
import { isBlobRequest, serveBlob } from "./blob";
import { releaseCacheLock, serveFunctionWithCache, storeGeneratedResponse } from "./cache";
import { contentType } from "./content-type";
import {
  type ControlResolution,
  encodeRuntimeEnvironment,
  resolveDeployment,
  resolveProjectDeployment,
} from "./control";
import { platformError } from "./error-page";
import { enforceFirewall } from "./firewall";
import { serveImage } from "./image";
import { collectVital, insightsScript, instrumentHtml } from "./insights";
import { loadManifest } from "./manifest-cache";
import { previewCapture } from "./preview-capture";
import { prewarmsColdStarts, prewarmTarget, warmDue } from "./prewarm";
import { ResolutionNotFoundError } from "./resolution-cache";
import { notFoundPage, resolveRequest, selectAssetVariant } from "./resolve";
import { applyBulkRedirects, resolveMicrofrontend } from "./routing";
import { loadRuntimeConfig } from "./runtime-config";
import type { ArtifactManifest, BuildFunction, Env, RevalidationMessage } from "./types";
import { recordUsage } from "./usage";

export interface ServedDeployment extends ControlResolution {
  response: Response;
}

export async function serveDeployment(
  request: Request,
  env: Env,
  context: ExecutionContext,
): Promise<ServedDeployment> {
  const deployment = await resolveDeployment(request, env, context);
  // The dashboard's screenshot: served like any visit, never counted or billed.
  const preview = await previewCapture(request, env, deployment.deploymentId);
  if (preview) {
    // A screenshot isn't a visitor: it doesn't wake the app ahead of time.
    const served = await serveResolvedDeployment(preview.request, preview.env, context, {
      ...deployment,
      alwaysOn: false,
      prewarm: false,
    });
    return { ...served, analyticsEnabled: false };
  }
  return serveResolvedDeployment(request, env, context, deployment);
}

async function serveResolvedDeployment(
  request: Request,
  env: Env,
  context: ExecutionContext,
  deployment: ControlResolution,
): Promise<ServedDeployment> {
  if (deployment.billingBlocked) {
    return {
      ...deployment,
      response: platformError(
        request,
        "USAGE_LIMIT_REACHED",
        deployment.billingBlockReason ?? undefined,
      ),
    };
  }
  const firewallResponse = await enforceFirewall(request, env, deployment);
  if (firewallResponse) return { ...deployment, response: firewallResponse };
  const pathname = new URL(request.url).pathname;
  if (pathname === "/_multivrs/analytics.js" || pathname === "/_multivrs/insights.js") {
    return { ...deployment, response: insightsScript() };
  }
  if (pathname === "/_multivrs/events" && request.method === "POST") {
    return { ...deployment, response: await collectAnalyticsEvent(request, env, deployment) };
  }
  if (pathname === "/_multivrs/vitals" && request.method === "POST") {
    return { ...deployment, response: await collectVital(request, env, deployment) };
  }
  if (isBlobRequest(pathname)) {
    return { ...deployment, response: await serveBlob(request, env, deployment) };
  }

  const runtimeConfig = await loadRuntimeConfig(env, context, deployment);
  if (pathname.startsWith("/_multivrs/edge-config/")) {
    const key = decodeURIComponent(pathname.slice("/_multivrs/edge-config/".length));
    if (!Object.hasOwn(runtimeConfig.edgeConfig, key)) {
      return result(deployment, "Edge Config key not found", 404);
    }
    recordUsage(env, deployment.projectId, "edge_config_reads");
    return {
      ...deployment,
      response: Response.json(runtimeConfig.edgeConfig[key], {
        headers: { "cache-control": "public, max-age=60, stale-while-revalidate=300" },
      }),
    };
  }

  const redirect = applyBulkRedirects(request, runtimeConfig);
  if (redirect) return { ...deployment, response: redirect };

  const hop = Number(request.headers.get("x-multivrs-microfrontend-hop") ?? 0);
  if (hop < 4) {
    const mounted = resolveMicrofrontend(request, runtimeConfig);
    if (mounted) {
      const target = await resolveProjectDeployment(mounted.targetProjectId, env, context);
      const served = await serveResolvedDeployment(mounted.request, env, context, target);
      const headers = new Headers(served.response.headers);
      headers.set("x-multivrs-microfrontend", mounted.targetProjectId);
      recordUsage(env, deployment.projectId, "microfrontend_routing");
      return {
        ...deployment,
        response: new Response(served.response.body, {
          headers,
          status: served.response.status,
          statusText: served.response.statusText,
        }),
      };
    }
  }

  const manifest = await loadManifest(env, context, deployment.artifactHash);
  if (!manifest) {
    return { ...deployment, response: platformError(request, "DEPLOYMENT_FILES_MISSING") };
  }
  if (pathname === "/_image") {
    return {
      ...deployment,
      response: await serveImage(
        request,
        env,
        context,
        manifest,
        deployment.artifactHash,
        deployment.projectId,
      ),
    };
  }
  const resolved = resolveRequest(manifest, pathname);
  if (!resolved) {
    const page = notFoundPage(manifest);
    if (!page) return { ...deployment, response: platformError(request, "NOT_FOUND") };
    // The app's own 404 page, with a real 404 status and no shared caching.
    const served = await serveStatic(request, env, context, deployment, page);
    const headers = new Headers(served.headers);
    headers.set("cache-control", "no-store");
    return {
      ...deployment,
      response: instrumentHtml(new Response(served.body, { headers, status: 404 }), deployment),
    };
  }
  if (resolved.type === "function") {
    const response = await serveFunctionWithCache(
      request,
      env,
      context,
      deployment,
      runtimeConfig,
      {
        generate: () =>
          invokeFunctionResponse(request, env, deployment, manifest, resolved.function),
      },
    );
    return { ...deployment, response };
  }
  const file = selectAssetVariant(manifest, resolved.file, request.headers.get("accept") ?? "");
  if (file.path.endsWith(".html")) prewarm(request, env, context, deployment, manifest);
  return {
    ...deployment,
    response: instrumentHtml(
      await serveStatic(request, env, context, deployment, file),
      deployment,
    ),
  };
}

async function serveStatic(
  request: Request,
  env: Env,
  context: ExecutionContext,
  deployment: ControlResolution,
  file: ArtifactManifest["files"][number],
): Promise<Response> {
  const cacheUrl = new URL(request.url);
  cacheUrl.search = "";
  cacheUrl.searchParams.set("multivrs-asset", file.hash);
  const cacheKey = new Request(cacheUrl, { method: "GET" });
  if (request.method === "GET" && deployment.cacheMode !== "bypass") {
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
  }
  const object = await env.ARTIFACTS.get(`blobs/${file.hash}`);
  if (!object) return new Response("Artifact blob not found", { status: 404 });
  const response = new Response(object.body, {
    headers: {
      "cache-control": cacheControl(deployment, file.path),
      "content-length": String(file.size),
      "content-type": contentType(file.path),
      etag: file.hash,
      vary: "Accept",
    },
  });
  if (request.method === "GET" && deployment.cacheMode !== "bypass") {
    context.waitUntil(caches.default.put(cacheKey, response.clone()));
  }
  return response;
}

async function invokeFunctionResponse(
  request: Request,
  env: Env,
  deployment: ControlResolution,
  manifest: ArtifactManifest,
  fn: BuildFunction,
): Promise<Response> {
  const entrypoint = manifest.files.find((file) => file.path === fn.entrypoint);
  if (!entrypoint) return new Response("Function artifact not found", { status: 502 });
  const forwarded = new Request(request);
  forwarded.headers.delete("x-multivrs-firewall-bypass");
  setRuntimeHeaders(forwarded.headers, deployment, fn);
  forwarded.headers.set(
    "x-multivrs-request-id",
    request.headers.get("x-multivrs-request-id") ?? crypto.randomUUID(),
  );
  forwarded.headers.set("x-forwarded-host", new URL(request.url).host);
  forwarded.headers.set("x-forwarded-proto", new URL(request.url).protocol.slice(0, -1));
  let response: Response;
  const startedAt = Date.now();
  if (fn.runtime === "edge" && env.DISPATCHER) {
    response = await env.DISPATCHER.get(deployment.deploymentId).fetch(forwarded);
  } else if (fn.runtime === "edge" && env.RUNTIME_ORIGIN_SECRET && env.RUNTIME_WORKERS_SUBDOMAIN) {
    response = await fetchStandaloneRuntime(
      forwarded,
      deployment.deploymentId,
      env.RUNTIME_ORIGIN_SECRET,
      env.RUNTIME_WORKERS_SUBDOMAIN,
    );
  } else if (env.COMPUTE) {
    // Compute bills the app's memory for the time it's awake.
    response = await env.COMPUTE.fetch(forwarded);
    // The compute layer's own failure (not the app's): show the platform page.
    if (response.headers.get("x-multivrs-error") === "APP_UNAVAILABLE") {
      return platformError(request, "APP_UNAVAILABLE");
    }
  } else if (fn.runtime === "node" || fn.runtime === "bun") {
    const incoming = new URL(request.url);
    const endpoint = new URL(
      `/api/deployments/${deployment.deploymentId}/serve${incoming.pathname}`,
      env.CONTROL_PLANE_URL,
    );
    endpoint.search = incoming.search;
    response = await fetch(new Request(endpoint, forwarded));
  } else {
    return platformError(request, "APP_UNAVAILABLE");
  }
  const durationMs = Date.now() - startedAt;
  recordUsage(env, deployment.projectId, "function_invocations");
  recordUsage(env, deployment.projectId, "function_duration_ms", durationMs, [fn.runtime]);
  const upstream = instrumentHtml(
    meterOriginTransfer(response, env, deployment.projectId),
    deployment,
  );
  const headers = new Headers(upstream.headers);
  if (deployment.cacheMode === "bypass") {
    headers.set("cache-control", "private, no-store");
  } else if (deployment.cacheMode === "aggressive") {
    headers.set("cache-control", cacheControl(deployment));
  } else if (!headers.has("cache-control")) {
    headers.set("cache-control", "private, no-store");
  }
  return new Response(upstream.body, {
    headers,
    status: upstream.status,
    statusText: upstream.statusText,
  });
}

/** Which app compute should run, and with what environment. */
function setRuntimeHeaders(headers: Headers, deployment: ControlResolution, fn: BuildFunction) {
  headers.set("x-multivrs-artifact", deployment.artifactHash);
  headers.set("x-multivrs-deployment", deployment.deploymentId);
  headers.set("x-multivrs-entrypoint", fn.entrypoint);
  headers.set("x-multivrs-function", fn.name);
  headers.set("x-multivrs-runtime", fn.runtime);
  headers.set("x-multivrs-environment", encodeRuntimeEnvironment(deployment.runtimeEnvironment));
  headers.set("x-multivrs-project", deployment.projectId);
}

/**
 * A visitor opened a page: wake the deployment's app in the background, so
 * it's running before they reach a server route (see prewarm.ts). Carries
 * none of the visitor's request; compute starts the app and answers itself.
 */
function prewarm(
  request: Request,
  env: Env,
  context: ExecutionContext,
  deployment: ControlResolution,
  manifest: ArtifactManifest,
) {
  if (!env.COMPUTE || request.method !== "GET" || !prewarmsColdStarts(deployment)) return;
  const fn = prewarmTarget(manifest);
  if (!fn || !warmDue(deployment.deploymentId)) return;
  const headers = new Headers({ "x-multivrs-warm": "1" });
  setRuntimeHeaders(headers, deployment, fn);
  const warm = new Request(new URL("/", request.url), { headers });
  context.waitUntil(
    env.COMPUTE.fetch(warm)
      .then((response) => response.body?.cancel())
      .catch(() => undefined),
  );
}

function meterOriginTransfer(response: Response, env: Env, projectId: string): Response {
  if (!response.body) return response;
  let bytes = 0;
  const measured = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      flush() {
        recordUsage(env, projectId, "fast_origin_transfer", bytes);
      },
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(measured, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
}

/**
 * The deployment a stored page came from: the one its address serves (a
 * preview has its own), or the project's when mounted under another site.
 * Null once a newer deployment replaced it, as nobody asks for that copy now.
 */
async function revalidatedDeployment(
  message: RevalidationMessage,
  request: Request,
  env: Env,
  context: ExecutionContext,
): Promise<ControlResolution | null> {
  const atHost = await resolveDeployment(request, env, context).catch((error: unknown) => {
    if (error instanceof ResolutionNotFoundError) return null;
    throw error;
  });
  const deployment =
    atHost?.projectId === message.projectId
      ? atHost
      : await resolveProjectDeployment(message.projectId, env, context);
  if (message.deploymentId && message.deploymentId !== deployment.deploymentId) return null;
  return deployment;
}

export async function processRevalidation(
  message: RevalidationMessage,
  env: Env,
  context: ExecutionContext,
): Promise<void> {
  try {
    const request = new Request(message.requestUrl, {
      headers: new Headers(message.requestHeaders),
      method: "GET",
    });
    const deployment = await revalidatedDeployment(message, request, env, context);
    if (!deployment) return;
    const manifest = await loadManifest(env, context, deployment.artifactHash);
    if (!manifest) throw new Error("Deployment artifact not found during revalidation");
    const resolved = resolveRequest(manifest, new URL(request.url).pathname);
    if (resolved?.type !== "function") return;
    const config = await loadRuntimeConfig(env, context, deployment);
    const response = await invokeFunctionResponse(
      request,
      env,
      deployment,
      manifest,
      resolved.function,
    );
    await storeGeneratedResponse(env, deployment, config, message.cacheKey, response);
  } finally {
    await releaseCacheLock(env, message.cacheKey, message.lockOwner);
  }
}

function result(deployment: ControlResolution, body: string, status: number): ServedDeployment {
  return { ...deployment, response: new Response(body, { status }) };
}

function cacheControl(deployment: ControlResolution, path?: string): string {
  if (deployment.cacheMode === "bypass") return "private, no-store";
  const immutable = path && !path.endsWith(".html") && deployment.cacheMode === "smart";
  if (immutable) return "public, max-age=31536000, immutable";
  return `public, max-age=${deployment.browserTtl}, s-maxage=${deployment.edgeTtl}, stale-while-revalidate=${deployment.staleWindow}`;
}

/** Forward to a deployment's own Worker over workers.dev, proving the serve Worker sent it. */
async function fetchStandaloneRuntime(
  forwarded: Request,
  deploymentId: string,
  secret: string,
  subdomain: string,
): Promise<Response> {
  const incoming = new URL(forwarded.url);
  const target = new URL(
    `${incoming.pathname}${incoming.search}`,
    `https://${runtimeScriptName(deploymentId)}.${subdomain}.workers.dev`,
  );
  const request = new Request(target, forwarded);
  request.headers.set(RUNTIME_ORIGIN_HEADER, await runtimeOriginKey(secret, deploymentId));
  return fetch(request, { redirect: "manual" });
}
