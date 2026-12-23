// Multivrs Auth for Next.js, with the App Router or the Pages Router.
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

import { type NextRequest, NextResponse } from "next/server";
import { ADDING, handleAccounts, type Kept, keptAfterSignIn, readKept } from "./accounts";
import { Auth, type AuthConfig, type Tokens, type User } from "./client";
import { AuthError } from "./errors";
import {
  arrive,
  BROWSER,
  type FlowCookies,
  guestTokenFor,
  handleFlow,
  NEXT,
  NOTICE,
  ONE_DAY,
  ownPages,
  pageUrl,
  providerOf,
  type SignInPages,
  startedAgain,
  TRY_AGAIN,
  visitorOf,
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
import { ASKED, handleShare, linkedSites, type SitesOptions, shouldAsk } from "./sites";

export interface NextAuthOptions extends Partial<AuthConfig>, SignInPages, SitesOptions {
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

/** A request as getServerSideProps and pages/api have it. */
export interface PagesRequest {
  headers: Record<string, string | string[] | undefined>;
  cookies: Partial<Record<string, string>>;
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
  let linked: ReturnType<typeof linkedSites> | undefined;
  const getSites = () => {
    linked ??= linkedSites(options);
    return linked;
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
    for (const name of [scope.access, scope.refresh, scope.others])
      response.cookies.delete({ name, path: "/", domain: scope.domain });
  };

  /** What this browser holds now. */
  const held = (request: NextRequest) => {
    const scope = scopeOf(request.headers);
    return {
      access: request.cookies.get(scope.access)?.value,
      refresh: request.cookies.get(scope.refresh)?.value,
      kept: readKept(request.cookies.get(scope.others)?.value),
      adding: request.cookies.has(ADDING),
    };
  };
  const setKept = (response: NextResponse, request: NextRequest, kept: Kept[]) => {
    const scope = scopeOf(request.headers);
    const secure = originOf(request).startsWith("https:");
    response.cookies.set(scope.others, kept.length ? JSON.stringify(kept) : "", {
      ...cookieOptions(secure, kept.length ? THIRTY_DAYS : 0),
      domain: scope.domain,
    });
  };
  /** Someone has signed in, perhaps to one more account. */
  const setSignedIn = async (response: NextResponse, request: NextRequest, tokens: Tokens) => {
    const before = held(request);
    const secure = originOf(request).startsWith("https:");
    setTokens(response, tokens, secure, scopeOf(request.headers));
    if (!before.adding && !before.kept.length) return;
    setKept(response, request, await keptAfterSignIn(getClient(), tokens, before));
    if (before.adding) response.cookies.delete({ name: ADDING, path: basePath });
  };

  // ------------------------------------------------------------ route handler

  /** The form on the app's own page. */
  async function flow(request: NextRequest): Promise<Response> {
    const origin = originOf(request);
    const cookies: FlowCookies = {
      notice: request.cookies.get(NOTICE)?.value,
      next: request.cookies.get(NEXT)?.value,
      browser: request.cookies.get(BROWSER)?.value,
      session: held(request).refresh,
    };
    const reply = await handleFlow(getClient(), request, origin, cookies);
    const response = new NextResponse(reply.body, { status: reply.status, headers: reply.headers });
    if (reply.tokens) await setSignedIn(response, request, reply.tokens);
    if (reply.noticeRead)
      for (const name of [NOTICE, NEXT]) response.cookies.delete({ name, path: basePath });
    if (reply.browser)
      response.cookies.set(
        BROWSER,
        reply.browser,
        cookieOptions(origin.startsWith("https:"), ONE_DAY, basePath),
      );
    return response;
  }

  async function accounts(request: NextRequest): Promise<Response> {
    const origin = originOf(request);
    const reply = await handleAccounts(getClient(), request, origin, held(request));
    const response = new NextResponse(reply.body, { status: reply.status, headers: NO_STORE });
    if (reply.tokens)
      setTokens(response, reply.tokens, origin.startsWith("https:"), scopeOf(request.headers));
    if (reply.kept) setKept(response, request, reply.kept);
    return response;
  }

  async function GET(request: NextRequest): Promise<Response> {
    const action = request.nextUrl.pathname.slice(basePath.length).replace(/^\/+/, "");
    const origin = originOf(request);
    const secure = origin.startsWith("https:");
    const client = getClient();

    if (action === "flow") return flow(request);
    if (action === "accounts") return accounts(request);

    if (action === "share" || action === "shared") {
      const share = await handleShare(client, action, {
        ...getSites(),
        origin,
        basePath,
        params: request.nextUrl.searchParams,
        asked: request.cookies.get(ASKED)?.value,
        headers: request.headers,
        who: auth,
      });
      if (!share) return new Response("Not found", { status: 404 });
      const response = NextResponse.redirect(share.url);
      if (share.tokens) await setSignedIn(response, request, share.tokens);
      if (share.cookie) {
        const { value, maxAge } = share.cookie;
        response.cookies.set(ASKED, value, cookieOptions(secure, maxAge, basePath));
      }
      return response;
    }

    if (action === "sign-in" || action === "sign-up") {
      const params = request.nextUrl.searchParams;
      const asked = request.cookies.get(ASKED)?.value;
      if (action === "sign-in" && shouldAsk(getSites().main, origin, params, asked)) {
        const ask = new URL(`${basePath}/share?sign_in=1`, origin);
        ask.searchParams.set("return_to", safePath(params.get("return_to")));
        return NextResponse.redirect(ask);
      }
      const returnTo = safePath(params.get("return_to"));
      const provider = providerOf(params);
      const own = action === "sign-up" ? getPages().signUp : getPages().signIn;
      const { access, refresh, adding: already } = held(request);
      const adding = params.has("add");
      const fresh = params.has("fresh");
      const mark = (response: NextResponse) => {
        if (adding) response.cookies.set(ADDING, "1", cookieOptions(secure, 600, basePath));
        return response;
      };
      if (own && !provider && !startedAgain(params))
        return mark(
          NextResponse.redirect(
            pageUrl(own, origin, returnTo, adding ? "add_account" : fresh ? "fresh" : undefined),
          ),
        );
      const redirectUri = options.redirectUri ?? `${origin}${basePath}/callback`;
      const again = params.has("again");
      const started = await client.signIn({
        redirectUri,
        signUp: action === "sign-up",
        provider,
        // Their form takes it from there.
        inApp: !!provider && params.has("from"),
        // One more account, or proof it's them: not the sign-in Auth remembers.
        forceLogin: adding || fresh || (already && !provider),
        guestToken: await guestTokenFor(client, access, refresh),
        language: params.get("language") ?? undefined,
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
      return mark(response);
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
      if (!code && pending.from) {
        const back = NextResponse.redirect(
          pageUrl(safePath(pending.from), origin, safePath(pending.returnTo)),
        );
        back.cookies.delete({ name: PENDING, path: basePath });
        try {
          const visitor = { ...visitorOf(request), session: held(request).refresh };
          const next = await arrive(client, params, pending.verifier, visitor);
          if (next?.tokens) {
            const response = NextResponse.redirect(new URL(safePath(pending.returnTo), origin));
            response.cookies.delete({ name: PENDING, path: basePath });
            await setSignedIn(response, request, next.tokens);
            return response;
          }
          if (next) {
            back.cookies.set(NEXT, JSON.stringify(next), cookieOptions(secure, 60, basePath));
            return back;
          }
        } catch (error) {
          const why = error instanceof AuthError && error.status ? error.message : TRY_AGAIN;
          back.cookies.set(NOTICE, why, cookieOptions(secure, 60, basePath));
          return back;
        }
      }
      // The provider didn't work out: back to the form, to say why.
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
      await setSignedIn(response, request, tokens);
      return response;
    }

    if (action === "session") {
      if (crossSite(request.headers)) return new Response("Forbidden", { status: 403 });
      // auth() refreshes an old token and, in a route handler, saves the new one.
      const params = request.nextUrl.searchParams;
      const state = await current(params.has("renew"));
      const withProfile = params.get("profile") !== "0";
      return new Response(JSON.stringify(await sessionBody(getClient(), state, withProfile)), {
        headers: NO_STORE,
      });
    }

    return new Response("Not found", { status: 404 });
  }

  async function POST(request: NextRequest): Promise<Response> {
    const action = request.nextUrl.pathname.slice(basePath.length).replace(/^\/+/, "");
    if (action === "flow") return flow(request);
    if (action === "accounts") return accounts(request);
    if (action !== "sign-out") return new Response("Not found", { status: 404 });
    // Only this site's own pages may sign people out.
    const origin = originOf(request);
    const from = request.headers.get("origin");
    if (from && from !== origin) return new Response("Forbidden", { status: 403 });
    const scope = scopeOf(request.headers);
    // Every account signed in here: someone may be leaving a shared computer.
    const { refresh, kept } = held(request);
    const client = getClient();
    const tokens = [refresh, ...kept.map((one) => one.token)].filter((token) => !!token);
    await Promise.all(tokens.map((token) => client.revoke(token as string).catch(() => undefined)));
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
      // Another site asks the main one first, on the way there.
      const own = getSites().main ? undefined : getPages().signIn;
      const page = own ?? `${basePath}/sign-in`;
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

  /**
   * The signed-in user's ids and claims, or null. In the Pages Router give it
   * the request: `await auth(req)`.
   */
  const auth = (request?: PagesRequest) => current(false, request);

  /** What the Pages Router gives, read like the App Router's. */
  const fromPages = ({ cookies: found, headers: sent }: PagesRequest) => {
    const list = new Headers();
    for (const [name, value] of Object.entries(sent))
      for (const one of [value ?? []].flat()) list.append(name, one);
    const store = {
      get: (name: string) => (found[name] === undefined ? undefined : { value: found[name] }),
      // proxy.ts keeps them fresh there.
      set: () => {},
    };
    return { list, store };
  };

  const fromApp = async () => {
    // Next.js lets no page of the Pages Router import this at the top.
    const { cookies, headers } = await import("next/headers");
    return { list: await headers(), store: await cookies() };
  };

  /** `renew` asks for a new token, for changes the one they have can't know of. */
  async function current(renew = false, request?: PagesRequest): Promise<AuthState | null> {
    const { list, store } = request ? fromPages(request) : await fromApp();
    const scope = scopeOf(list);
    let token = store.get(scope.access)?.value;
    const client = getClient();
    if (renew || stale(token)) {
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
  async function currentUser(request?: PagesRequest): Promise<User | null> {
    const state = await auth(request);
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
