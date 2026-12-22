// Multivrs Auth for any framework built on the web's Request and Response:
// swift-rust, Bun, Hono, Remix and the like. The framework packages
// (@multivrs/swift-rust and others) wrap this; use it directly elsewhere.
//
//   const auth = createWebAuth({ protect: ["/dashboard"] });
//   // Requests under /api/auth (sign-in, sign-up, callback, sign-out):
//   if (url.pathname.startsWith(auth.basePath)) return auth.handle(request);
//   // Anywhere else: who is signed in, and any cookies to update.
//   const session = await auth.session(request);
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Set MULTIVRS_AUTH_COOKIE_DOMAIN=example.com on every site to share one login
// between example.com and its subdomains.

import { Auth, type AuthConfig, type Tokens, type User } from "./client";
import { AuthError } from "./errors";
import {
  handleFlow,
  NOTICE,
  ownPages,
  pageUrl,
  providerOf,
  type SignInPages,
  wantsHosted,
} from "./flow";
import type { Claims } from "./jwt";
import {
  AGAIN,
  type CookieScope,
  cookieOptions,
  crossSite,
  first,
  hostOf,
  NO_STORE,
  PENDING,
  safePath,
  scopeFor,
  sessionBody,
  sharedDomain,
  stale,
  THIRTY_DAYS,
} from "./shared";

export interface WebAuthOptions extends Partial<AuthConfig>, SignInPages {
  /** Where the sign-in routes live. Default `/api/auth`. */
  basePath?: string;
  /** Paths that need a signed-in user: prefixes, or a function. */
  protect?: string[] | ((pathname: string) => boolean);
  /** Where people land after signing out. Default `/`. */
  afterSignOut?: string;
  /**
   * Share one login between a domain and all its subdomains: `example.com`
   * covers `www.example.com` and `app.example.com`. Set the same value on every
   * site, each using the same Auth app. Every subdomain then receives the login
   * cookies, so only use a domain whose subdomains you all control. Hosts
   * outside the domain (localhost, previews) keep their own login.
   */
  cookieDomain?: string;
}

export interface AuthState {
  userId: string;
  sessionId: string;
  claims: Claims;
  /** The access token, for calling your own APIs. */
  token: string;
}

export interface WebSession {
  /** Who is signed in, or null. */
  state: AuthState | null;
  /**
   * `Set-Cookie` values to send back: fresh tokens after a refresh, or
   * clearing ones when the session ended elsewhere. Often empty.
   */
  cookies: string[];
  /** The same changes, for frameworks with a cookie API. */
  changes: CookieChange[];
}

/** A cookie to set; a `maxAge` of 0 deletes it. */
export interface CookieChange {
  name: string;
  value: string;
  settings: CookieSettings;
}

export interface CookieSettings {
  maxAge: number;
  path?: string;
  domain?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "lax";
}

/** One `Set-Cookie` value. */
export function serializeCookie(name: string, value: string, settings: CookieSettings): string {
  let cookie = `${name}=${encodeURIComponent(value)}; Path=${settings.path ?? "/"}; Max-Age=${settings.maxAge}`;
  if (settings.domain) cookie += `; Domain=${settings.domain}`;
  if (settings.httpOnly) cookie += "; HttpOnly";
  if (settings.secure) cookie += "; Secure";
  if (settings.sameSite) cookie += "; SameSite=Lax";
  return cookie;
}

/** The cookies the browser sent. */
export function readCookies(request: Request): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    // The first one wins, as browsers send the most specific cookie first.
    if (cookies.has(name)) continue;
    try {
      cookies.set(name, decodeURIComponent(part.slice(at + 1).trim()));
    } catch {
      cookies.set(name, part.slice(at + 1).trim());
    }
  }
  return cookies;
}

/**
 * The address in the browser's address bar. The request's own URL is the
 * server's idea of it, which is wrong behind a proxy and when one app serves
 * several hosts.
 */
function originOf(request: Request): string {
  const url = new URL(request.url);
  const host = hostOf(request.headers);
  if (!host) return url.origin;
  const proto = first(request.headers.get("x-forwarded-proto")) || url.protocol.replace(":", "");
  try {
    return new URL(`${proto === "https" ? "https" : "http"}://${host}`).origin;
  } catch {
    return url.origin;
  }
}

/** A redirect whose headers can still take cookies. */
function redirect(location: string, cookies: string[] = [], status = 307): Response {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status, headers });
}

export function createWebAuth(options: WebAuthOptions = {}) {
  const basePath = (options.basePath ?? "/api/auth").replace(/\/+$/, "");
  let client: Auth | undefined;
  const getClient = () => {
    client ??= new Auth({
      issuer: options.issuer ?? process.env.MULTIVRS_AUTH_ISSUER ?? "",
      clientId: options.clientId ?? process.env.MULTIVRS_AUTH_CLIENT_ID ?? "",
      secretKey: options.secretKey ?? process.env.MULTIVRS_AUTH_SECRET_KEY,
      redirectUri: options.redirectUri,
      fetch: options.fetch,
    });
    return client;
  };
  let domain: { value: string | undefined } | undefined;
  const scopeOf = (request: Request): CookieScope => {
    domain ??= {
      value: sharedDomain(options.cookieDomain ?? process.env.MULTIVRS_AUTH_COOKIE_DOMAIN),
    };
    return scopeFor(request.headers, domain.value);
  };
  let pages: ReturnType<typeof ownPages> | undefined;
  const getPages = () => {
    pages ??= ownPages(options);
    return pages;
  };
  // Signing in never needs signing in, however wide `protect` is.
  const isProtected = (pathname: string) =>
    pathname !== getPages().signIn && pathname !== getPages().signUp && guarded(pathname);
  const guarded = (pathname: string) =>
    typeof options.protect === "function"
      ? options.protect(pathname)
      : (options.protect ?? []).some(
          (prefix) => pathname === prefix || pathname.startsWith(`${prefix.replace(/\/+$/, "")}/`),
        );
  const isSecure = (request: Request) => originOf(request).startsWith("https:");

  const tokenChanges = (request: Request, tokens: Tokens): CookieChange[] => {
    const scope = scopeOf(request);
    const settings = { ...cookieOptions(isSecure(request), THIRTY_DAYS), domain: scope.domain };
    const changes = [{ name: scope.access, value: tokens.accessToken, settings }];
    if (tokens.refreshToken) {
      changes.push({ name: scope.refresh, value: tokens.refreshToken, settings });
    }
    return changes;
  };
  // A cookie only goes away when it is deleted with the domain it was set with.
  const clearingChanges = (request: Request): CookieChange[] => {
    const scope = scopeOf(request);
    return [scope.access, scope.refresh].map((name) => ({
      name,
      value: "",
      settings: { maxAge: 0, domain: scope.domain },
    }));
  };
  const serialize = (changes: CookieChange[]) =>
    changes.map((change) => serializeCookie(change.name, change.value, change.settings));
  const tokenCookies = (request: Request, tokens: Tokens) =>
    serialize(tokenChanges(request, tokens));
  const clearingCookies = (request: Request) => serialize(clearingChanges(request));
  const clearPending = () => serializeCookie(PENDING, "", { maxAge: 0, path: basePath });

  /** The address of the sign-in page, coming back to `returnTo` afterwards. */
  function signInUrl(request: Request, returnTo?: string): string {
    const own = getPages().signIn;
    if (own) return pageUrl(own, originOf(request), returnTo && safePath(returnTo));
    const url = new URL(`${basePath}/sign-in`, originOf(request));
    if (returnTo) url.searchParams.set("return_to", safePath(returnTo));
    return url.toString();
  }

  // ------------------------------------------------------------ sign-in routes

  /**
   * Answers every request under `basePath`; anything else gets a 404. Give
   * `body` where the framework has already read the request's.
   */
  async function handle(request: Request, body?: unknown): Promise<Response> {
    const url = new URL(request.url);
    const action = url.pathname.slice(basePath.length).replace(/^\/+/, "");
    const origin = originOf(request);
    const secure = origin.startsWith("https:");
    const auth = getClient();

    if (action === "flow" && ["GET", "POST"].includes(request.method)) {
      const notice = readCookies(request).get(NOTICE);
      const reply = await handleFlow(auth, request, origin, notice, body);
      const headers = new Headers(reply.headers);
      const cookies = reply.tokens ? tokenCookies(request, reply.tokens) : [];
      if (reply.noticeRead)
        cookies.push(serializeCookie(NOTICE, "", { maxAge: 0, path: basePath }));
      for (const cookie of cookies) headers.append("set-cookie", cookie);
      return new Response(reply.body, { status: reply.status, headers });
    }

    if (request.method === "POST") {
      if (action !== "sign-out") return new Response("Not found", { status: 404 });
      // Only this site's own pages may sign people out.
      const from = request.headers.get("origin");
      if (from && from !== origin) return new Response("Forbidden", { status: 403 });
      const refreshToken = readCookies(request).get(scopeOf(request).refresh);
      if (refreshToken) await auth.revoke(refreshToken).catch(() => undefined);
      return redirect(
        new URL(safePath(options.afterSignOut), origin).toString(),
        clearingCookies(request),
        303,
      );
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Not found", { status: 404 });
    }

    if (action === "sign-in" || action === "sign-up") {
      const returnTo = safePath(url.searchParams.get("return_to"));
      const provider = providerOf(url.searchParams);
      const own = action === "sign-up" ? getPages().signUp : getPages().signIn;
      if (own && !provider && !wantsHosted(url.searchParams))
        return redirect(pageUrl(own, origin, returnTo));
      const redirectUri = options.redirectUri ?? `${origin}${basePath}/callback`;
      const started = await auth.signIn({
        redirectUri,
        signUp: action === "sign-up",
        provider,
        state: url.searchParams.has("again") ? `${AGAIN}${crypto.randomUUID()}` : undefined,
      });
      const pending = JSON.stringify({
        state: started.state,
        verifier: started.codeVerifier,
        returnTo,
        redirectUri,
        ...(provider ? { from: safePath(url.searchParams.get("from")) } : {}),
      });
      return redirect(started.url, [
        serializeCookie(PENDING, pending, cookieOptions(secure, 600, basePath)),
      ]);
    }

    if (action === "callback") {
      const params = url.searchParams;
      let pending:
        | { state: string; verifier: string; returnTo: string; redirectUri: string; from?: string }
        | undefined;
      try {
        pending = JSON.parse(readCookies(request).get(PENDING) ?? "");
      } catch {
        pending = undefined;
      }
      const fail = (reason: string) =>
        redirect(new URL(`/?auth_error=${encodeURIComponent(reason)}`, origin).toString(), [
          clearPending(),
        ]);
      // Nothing was started here: someone began on their laptop, then opened
      // the emailed link on their phone. They're signed in with Auth now, so
      // starting over takes no typing. The code is ignored, since it isn't
      // ours to trust. Once only, or a browser that keeps no cookies would loop.
      if (!pending && params.has("code") && !params.get("state")?.startsWith(AGAIN)) {
        return redirect(new URL(`${basePath}/sign-in?again=1`, origin).toString());
      }
      // The state must match what this browser started, and the response must
      // come from our own issuer (not a look-alike).
      if (!pending || params.get("state") !== pending.state) return fail("invalid_state");
      const iss = params.get("iss");
      if (iss && iss !== auth.issuer) return fail("wrong_issuer");
      const code = params.get("code");
      // Google or GitHub didn't work out: back to the form, to say why.
      if (!code && pending.from) {
        const notice = params.get("error_description") ?? "Sign-in was cancelled. Try again.";
        return redirect(pageUrl(safePath(pending.from), origin, safePath(pending.returnTo)), [
          clearPending(),
          serializeCookie(NOTICE, notice, cookieOptions(secure, 60, basePath)),
        ]);
      }
      if (!code) return fail(params.get("error") ?? "access_denied");
      let tokens: Tokens;
      try {
        tokens = await auth.exchangeCode(code, pending.verifier, pending.redirectUri);
      } catch (error) {
        return fail(error instanceof AuthError ? error.code : "server_error");
      }
      return redirect(new URL(safePath(pending.returnTo), origin).toString(), [
        clearPending(),
        ...tokenCookies(request, tokens),
      ]);
    }

    if (action === "session") {
      if (crossSite(request.headers)) return new Response("Forbidden", { status: 403 });
      const { state, cookies } = await session(request);
      const body = await sessionBody(auth, state, url.searchParams.get("profile") !== "0");
      const headers = new Headers(NO_STORE);
      for (const cookie of cookies) headers.append("set-cookie", cookie);
      return new Response(JSON.stringify(body), { headers });
    }

    return new Response("Not found", { status: 404 });
  }

  // ------------------------------------------------------------ sessions

  /**
   * Who sent the request. Refreshes an expiring token on the way, so send
   * `cookies` back with the response when there are any.
   * `token` is a fresh access token this request already received.
   */
  async function session(request: Request, token?: string): Promise<WebSession> {
    const auth = getClient();
    const scope = scopeOf(request);
    const cookies = readCookies(request);
    let access = token ?? cookies.get(scope.access);
    const refreshToken = cookies.get(scope.refresh);
    const changes: CookieChange[] = [];
    const result = (state: AuthState | null): WebSession => ({
      state,
      cookies: serialize(changes),
      changes,
    });

    if (stale(access) && refreshToken) {
      try {
        const tokens = await auth.refresh(refreshToken);
        access = tokens.accessToken;
        changes.push(...tokenChanges(request, tokens));
      } catch (error) {
        access = undefined;
        // The session was signed out elsewhere or expired.
        if (error instanceof AuthError && error.status && error.status < 500) {
          changes.push(...clearingChanges(request));
        }
      }
    }
    if (!access) return result(null);
    try {
      const claims = await auth.verify(access);
      return result({ userId: claims.sub, sessionId: claims.sid, claims, token: access });
    } catch {
      return result(null);
    }
  }

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function userOf(state: AuthState | null): Promise<User | null> {
    if (!state) return null;
    try {
      return await getClient().users.get(state.userId);
    } catch (error) {
      if (error instanceof AuthError && error.status === 404) return null;
      throw error;
    }
  }

  return {
    basePath,
    handle,
    session,
    userOf,
    isProtected,
    signInUrl,
    /** The underlying client, for the users and sessions APIs. */
    get client() {
      return getClient();
    },
    paths: {
      signIn: `${basePath}/sign-in`,
      signUp: `${basePath}/sign-up`,
      signOut: `${basePath}/sign-out`,
    },
  };
}

export type WebAuth = ReturnType<typeof createWebAuth>;
