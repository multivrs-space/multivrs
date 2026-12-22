import type { Env } from "./types";

/** Where Multivrs Auth runs; it finds the app from the host we pass on. */
const AUTH_ORIGIN = "https://auth.multivrs.space";
/** Hosts that turned out to be Auth's, so later requests go straight there. */
const KNOWN_MS = 60_000;
const known = new Map<string, number>();

/** Whether this host was a sign-in domain a moment ago. */
export function isAuthDomain(request: Request): boolean {
  return (known.get(new URL(request.url).hostname) ?? 0) > Date.now();
}

/**
 * An Auth app's own domain, such as login.example.com: no project has it, so
 * ask Auth. Null when Auth has no such app either.
 */
export async function serveAuthDomain(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (!env.AUTH_PROXY_SECRET || url.hostname.endsWith(".multivrs.app")) return null;
  if (url.protocol === "http:") {
    url.protocol = "https:";
    return Response.redirect(url.toString(), 308);
  }
  const headers = new Headers(request.headers);
  headers.set("x-multivrs-proxy", env.AUTH_PROXY_SECRET);
  headers.set("x-multivrs-host", url.hostname);
  headers.set("x-multivrs-client-ip", request.headers.get("cf-connecting-ip") ?? "");
  const response = await fetch(`${AUTH_ORIGIN}${url.pathname}${url.search}`, {
    body: request.body,
    headers,
    method: request.method,
    redirect: "manual",
  });
  if (response.headers.has("x-multivrs-no-app")) {
    known.delete(url.hostname);
    return null;
  }
  if (known.size >= 1000) known.clear();
  known.set(url.hostname, Date.now() + KNOWN_MS);
  return response;
}
