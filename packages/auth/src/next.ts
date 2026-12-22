// Multivrs Auth for Next.js (App Router).
//
//   // lib/auth.ts
//   export const { handlers, proxy, auth, currentUser } = multivrsAuth({ protect: ["/dashboard"] });
//   // app/api/auth/[...auth]/route.ts
//   export const { GET, POST } = handlers;
//   // proxy.ts (Next needs the function declared here, not re-exported)
//   import { proxy as authProxy } from "@/lib/auth";
//   export default function proxy(request: NextRequest) { return authProxy(request); }
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Set MULTIVRS_AUTH_COOKIE_DOMAIN=example.com on every site to share one login
// between example.com and its subdomains.

import { cookies, headers } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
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

export interface NextAuthOptions extends Partial<AuthConfig>, SignInPages {
  /** Where the route handler lives. Default `/api/auth`. */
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

/**
 * The address in the browser's address bar. `nextUrl` holds the server's own
 * idea of it, which is wrong behind a proxy and when one app serves several hosts.
 */
function originOf(request: NextRequest): string {
  const host = hostOf(request.headers);
  if (!host) return request.nextUrl.origin;
  const proto =
    first(request.headers.get("x-forwarded-proto")) || request.nextUrl.protocol.replace(":", "");
  try {
    return new URL(`${proto === "https" ? "https" : "http"}://${host}`).origin;
  } catch {
    return request.nextUrl.origin;
  }
}

export function multivrsAuth(options: NextAuthOptions = {}) {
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
  const scopeOf = (requestHeaders: Headers) => {
    domain ??= {
      value: sharedDomain(options.cookieDomain ?? process.env.MULTIVRS_AUTH_COOKIE_DOMAIN),
    };
    return scopeFor(requestHeaders, domain.value);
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

  const setTokens = (
    response: NextResponse,
    tokens: Tokens,
    secure: boolean,
    scope: CookieScope,
  ) => {
    const settings = { ...cookieOptions(secure, THIRTY_DAYS), domain: scope.domain };
    response.cookies.set(scope.access, tokens.accessToken, settings);
    if (tokens.refreshToken) response.cookies.set(scope.refresh, tokens.refreshToken, settings);
  };
  // A cookie only goes away when it is deleted with the domain it was set with.
  const clearTokens = (response: NextResponse, scope: CookieScope) => {
    for (const name of [scope.access, scope.refresh])
      response.cookies.delete({ name, path: "/", domain: scope.domain });
  };

  // ------------------------------------------------------------ route handler

  /** The form on the app's own page. */
  async function flow(request: NextRequest): Promise<Response> {
    const origin = originOf(request);
    const notice = request.cookies.get(NOTICE)?.value;
    const reply = await handleFlow(getClient(), request, origin, notice);
    const response = new NextResponse(reply.body, { status: reply.status, headers: reply.headers });
    if (reply.tokens)
      setTokens(response, reply.tokens, origin.startsWith("https:"), scopeOf(request.headers));
    if (reply.noticeRead) response.cookies.delete({ name: NOTICE, path: basePath });
    return response;
  }

  async function GET(request: NextRequest): Promise<Response> {
    const action = request.nextUrl.pathname.slice(basePath.length).replace(/^\/+/, "");
    const origin = originOf(request);
    const secure = origin.startsWith("https:");
    const client = getClient();

    if (action === "flow") return flow(request);

    if (action === "sign-in" || action === "sign-up") {
      const params = request.nextUrl.searchParams;
      const returnTo = safePath(params.get("return_to"));
      const provider = providerOf(params);
      const own = action === "sign-up" ? getPages().signUp : getPages().signIn;
      if (own && !provider && !wantsHosted(params))
        return NextResponse.redirect(pageUrl(own, origin, returnTo));
      const redirectUri = options.redirectUri ?? `${origin}${basePath}/callback`;
      const again = params.has("again");
      const started = await client.signIn({
        redirectUri,
        signUp: action === "sign-up",
        provider,
        state: again ? `${AGAIN}${crypto.randomUUID()}` : undefined,
      });
      const response = NextResponse.redirect(started.url);
      response.cookies.set(
        PENDING,
        JSON.stringify({
          state: started.state,
          verifier: started.codeVerifier,
          returnTo,
          redirectUri,
          ...(provider ? { from: safePath(params.get("from")) } : {}),
        }),
        cookieOptions(secure, 600, basePath),
      );
      return response;
    }

    if (action === "callback") {
      const params = request.nextUrl.searchParams;
      let pending:
        | { state: string; verifier: string; returnTo: string; redirectUri: string; from?: string }
        | undefined;
      try {
        pending = JSON.parse(request.cookies.get(PENDING)?.value ?? "");
      } catch {
        pending = undefined;
      }
      const fail = (reason: string) => {
        const response = NextResponse.redirect(
          new URL(`/?auth_error=${encodeURIComponent(reason)}`, origin),
        );
        response.cookies.delete({ name: PENDING, path: basePath });
        return response;
      };
      // Nothing was started here: someone began on their laptop, then opened
      // the emailed link on their phone. They're signed in with Auth now, so
      // starting over takes no typing. The code is ignored, since it isn't
      // ours to trust. Once only, or a browser that keeps no cookies would loop.
      if (!pending && params.has("code") && !params.get("state")?.startsWith(AGAIN))
        return NextResponse.redirect(new URL(`${basePath}/sign-in?again=1`, origin));
      // The state must match what this browser started, and the response must
      // come from our own issuer (not a look-alike).
      if (!pending || params.get("state") !== pending.state) return fail("invalid_state");
      const iss = params.get("iss");
      if (iss && iss !== client.issuer) return fail("wrong_issuer");
      const code = params.get("code");
      // Google or GitHub didn't work out: back to the form, to say why.
      if (!code && pending.from) {
        const response = NextResponse.redirect(
          pageUrl(safePath(pending.from), origin, safePath(pending.returnTo)),
        );
        response.cookies.delete({ name: PENDING, path: basePath });
        response.cookies.set(
          NOTICE,
          params.get("error_description") ?? "Sign-in was cancelled. Try again.",
          cookieOptions(secure, 60, basePath),
        );
        return response;
      }
      if (!code) return fail(params.get("error") ?? "access_denied");
      let tokens: Tokens;
      try {
        tokens = await client.exchangeCode(code, pending.verifier, pending.redirectUri);
      } catch (error) {
        return fail(error instanceof AuthError ? error.code : "server_error");
      }
      const response = NextResponse.redirect(new URL(safePath(pending.returnTo), origin));
      response.cookies.delete({ name: PENDING, path: basePath });
      setTokens(response, tokens, secure, scopeOf(request.headers));
      return response;
    }

    if (action === "session") {
      if (crossSite(request.headers)) return new Response("Forbidden", { status: 403 });
      // auth() refreshes an old token and, in a route handler, saves the new one.
      const state = await auth();
      const withProfile = request.nextUrl.searchParams.get("profile") !== "0";
      return new Response(JSON.stringify(await sessionBody(getClient(), state, withProfile)), {
        headers: NO_STORE,
      });
    }

    return new Response("Not found", { status: 404 });
  }

  async function POST(request: NextRequest): Promise<Response> {
    const action = request.nextUrl.pathname.slice(basePath.length).replace(/^\/+/, "");
    if (action === "flow") return flow(request);
    if (action !== "sign-out") return new Response("Not found", { status: 404 });
    // Only this site's own pages may sign people out.
    const origin = originOf(request);
    const from = request.headers.get("origin");
    if (from && from !== origin) return new Response("Forbidden", { status: 403 });
    const scope = scopeOf(request.headers);
    const refreshToken = request.cookies.get(scope.refresh)?.value;
    if (refreshToken)
      await getClient()
        .revoke(refreshToken)
        .catch(() => undefined);
    const response = NextResponse.redirect(new URL(safePath(options.afterSignOut), origin), 303);
    clearTokens(response, scope);
    return response;
  }

  // ------------------------------------------------------------ proxy

  /** Keeps tokens fresh on every request and sends signed-out people to sign in. */
  async function proxy(request: NextRequest): Promise<NextResponse> {
    const { pathname, search } = request.nextUrl;
    if (pathname.startsWith(basePath)) return NextResponse.next();
    const origin = originOf(request);
    const secure = origin.startsWith("https:");
    const auth = getClient();
    const scope = scopeOf(request.headers);
    let token = request.cookies.get(scope.access)?.value;
    const refreshToken = request.cookies.get(scope.refresh)?.value;
    let refreshed: Tokens | undefined;
    let ended = false;

    if (stale(token) && refreshToken) {
      try {
        refreshed = await auth.refresh(refreshToken);
        token = refreshed.accessToken;
      } catch (error) {
        // The session was signed out elsewhere or expired.
        if (error instanceof AuthError && error.status && error.status < 500) ended = true;
        token = undefined;
      }
    }
    let signedIn = false;
    if (token) {
      try {
        await auth.verify(token);
        signedIn = true;
      } catch {
        signedIn = false;
      }
    }

    if (!signedIn && isProtected(pathname)) {
      const page = getPages().signIn ?? `${basePath}/sign-in`;
      const response = NextResponse.redirect(pageUrl(page, origin, `${pathname}${search}`));
      if (ended) clearTokens(response, scope);
      return response;
    }
    if (refreshed && token) {
      // Hand the fresh token to this request as well as the browser.
      request.cookies.set(scope.access, token);
      const response = NextResponse.next({ request: { headers: request.headers } });
      setTokens(response, refreshed, secure, scope);
      return response;
    }
    const response = NextResponse.next();
    if (ended) clearTokens(response, scope);
    return response;
  }

  // ------------------------------------------------------------ server components

  /** The signed-in user's ids and claims, or null. */
  async function auth(): Promise<AuthState | null> {
    const store = await cookies();
    const scope = scopeOf(await headers());
    let token = store.get(scope.access)?.value;
    const client = getClient();
    if (stale(token)) {
      const refreshToken = store.get(scope.refresh)?.value;
      if (!refreshToken) return null;
      try {
        const tokens = await client.refresh(refreshToken);
        token = tokens.accessToken;
        try {
          store.set(scope.access, token, {
            ...cookieOptions(process.env.NODE_ENV === "production", THIRTY_DAYS),
            domain: scope.domain,
          });
        } catch {
          // Server components can't set cookies; the proxy keeps them fresh.
        }
      } catch {
        return null;
      }
    }
    if (!token) return null;
    try {
      const claims = await client.verify(token);
      return { userId: claims.sub, sessionId: claims.sid, claims, token };
    } catch {
      return null;
    }
  }

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(): Promise<User | null> {
    const state = await auth();
    if (!state) return null;
    try {
      return await getClient().users.get(state.userId);
    } catch (error) {
      if (error instanceof AuthError && error.status === 404) return null;
      throw error;
    }
  }

  return {
    handlers: { GET, POST },
    proxy,
    auth,
    currentUser,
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
