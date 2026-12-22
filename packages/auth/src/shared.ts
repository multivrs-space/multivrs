// Cookie names, security checks and host handling shared by the framework
// helpers (Next.js, the web helper and the framework packages built on it).

import type { Auth } from "./client";
import { AuthError } from "./errors";
import { decodeJwt } from "./jwt";

export const ACCESS = "mv_at";
export const REFRESH = "mv_rt";
export const PENDING = "mv_pkce";
/** Marks a sign-in started over from the callback. */
export const AGAIN = "again.";
/**
 * Shared cookies get their own names. A browser can hold a host-only and a
 * domain cookie with the same name, and sends both with no way to tell them apart.
 */
export const SHARED_ACCESS = "mv_at_shared";
export const SHARED_REFRESH = "mv_rt_shared";
export const OTHERS = "mv_others";
export const SHARED_OTHERS = "mv_others_shared";
/** Where every subdomain is a different customer's app. */
export const PUBLIC_DOMAINS = ["multivrs.app"];
export const THIRTY_DAYS = 60 * 60 * 24 * 30;

/** Only paths on this site, so a link can never bounce someone elsewhere. */
export function safePath(value: string | null | undefined): string {
  if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

/** Refresh a little early, so a token never expires mid-request. */
export function stale(token: string | undefined): boolean {
  if (!token) return true;
  try {
    const exp = decodeJwt(token).claims.exp;
    return typeof exp !== "number" || exp - 10 <= Date.now() / 1000;
  } catch {
    return true;
  }
}

export function cookieOptions(secure: boolean, maxAge: number, path = "/") {
  return { httpOnly: true, secure, sameSite: "lax" as const, path, maxAge };
}

/** The shared domain, tidied, or undefined when logins stay on one host. */
export function sharedDomain(value: string | undefined): string | undefined {
  const domain = value?.trim().toLowerCase().replace(/^\./, "");
  if (!domain) return undefined;
  if (!/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(domain)) {
    throw new AuthError(
      "config",
      `cookieDomain must be a domain such as example.com, not "${value}"`,
    );
  }
  if (PUBLIC_DOMAINS.includes(domain)) {
    throw new AuthError(
      "config",
      `cookieDomain can't be ${domain}: other people's apps live there too. Use your own domain.`,
    );
  }
  return domain;
}

export interface CookieScope {
  access: string;
  refresh: string;
  /** Other accounts signed in here. */
  others: string;
  domain?: string;
}

export const HOST_ONLY: CookieScope = { access: ACCESS, refresh: REFRESH, others: OTHERS };

/** The first entry of a forwarded header: the one nearest the browser. */
export function first(value: string | null): string {
  return (value?.split(",")[0] ?? "").trim().toLowerCase();
}

/** The host (with its port) that the browser asked for. */
export function hostOf(requestHeaders: Headers): string {
  return first(requestHeaders.get("x-forwarded-host")) || first(requestHeaders.get("host"));
}

/** Which cookies a host uses. Browsers refuse a domain the host isn't part of. */
export function scopeFor(requestHeaders: Headers, domain: string | undefined): CookieScope {
  if (!domain) return HOST_ONLY;
  const host = hostOf(requestHeaders).replace(/:\d+$/, "");
  return host === domain || host.endsWith(`.${domain}`)
    ? { access: SHARED_ACCESS, refresh: SHARED_REFRESH, others: SHARED_OTHERS, domain }
    : HOST_ONLY;
}

/**
 * What the session route answers, for React in the browser: who is signed in,
 * their public profile and a short-lived token for Multivrs APIs. Only this
 * site's own pages may read it.
 */
export async function sessionBody(
  client: Auth,
  state: { userId: string; sessionId: string; token: string; claims: { exp: number } } | null,
  withProfile: boolean,
): Promise<Record<string, unknown>> {
  if (!state) return { signedIn: false };
  return {
    signedIn: true,
    userId: state.userId,
    sessionId: state.sessionId,
    token: state.token,
    expiresAt: state.claims.exp,
    ...(withProfile ? { user: await client.profile(state.token).catch(() => null) } : {}),
  };
}

/** A request from another site, which may not read the session. */
export function crossSite(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  return !!site && site !== "same-origin" && site !== "none";
}

export const NO_STORE = {
  "cache-control": "no-store, private",
  "content-type": "application/json",
};
