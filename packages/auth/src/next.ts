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

import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { Auth, type AuthConfig, type Tokens, type User } from "./client";
import { AuthError } from "./errors";
import { type Claims, decodeJwt } from "./jwt";

export interface NextAuthOptions extends Partial<AuthConfig> {
  /** Where the route handler lives. Default `/api/auth`. */
  basePath?: string;
  /** Paths that need a signed-in user: prefixes, or a function. */
  protect?: string[] | ((pathname: string) => boolean);
  /** Where people land after signing out. Default `/`. */
  afterSignOut?: string;
}

export interface AuthState {
  userId: string;
  sessionId: string;
  claims: Claims;
  /** The access token, for calling your own APIs. */
  token: string;
}

const ACCESS = "mv_at";
const REFRESH = "mv_rt";
const PENDING = "mv_pkce";
const THIRTY_DAYS = 60 * 60 * 24 * 30;

/** Only paths on this site, so a link can never bounce someone elsewhere. */
function safePath(value: string | null | undefined): string {
  if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

/** Refresh a little early, so a token never expires mid-request. */
function stale(token: string | undefined): boolean {
  if (!token) return true;
  try {
    const exp = decodeJwt(token).claims.exp;
    return typeof exp !== "number" || exp - 10 <= Date.now() / 1000;
  } catch {
    return true;
  }
}

function cookieOptions(secure: boolean, maxAge: number, path = "/") {
  return { httpOnly: true, secure, sameSite: "lax" as const, path, maxAge };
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
  const isProtected = (pathname: string) =>
    typeof options.protect === "function"
      ? options.protect(pathname)
      : (options.protect ?? []).some(
          (prefix) => pathname === prefix || pathname.startsWith(`${prefix.replace(/\/+$/, "")}/`),
        );

  const setTokens = (response: NextResponse, tokens: Tokens, secure: boolean) => {
    response.cookies.set(ACCESS, tokens.accessToken, cookieOptions(secure, THIRTY_DAYS));
    if (tokens.refreshToken)
      response.cookies.set(REFRESH, tokens.refreshToken, cookieOptions(secure, THIRTY_DAYS));
  };
  const clearTokens = (response: NextResponse) => {
    response.cookies.delete(ACCESS);
    response.cookies.delete(REFRESH);
  };

  // ------------------------------------------------------------ route handler

  async function GET(request: NextRequest): Promise<Response> {
    const action = request.nextUrl.pathname.slice(basePath.length).replace(/^\/+/, "");
    const secure = request.nextUrl.protocol === "https:";
    const auth = getClient();

    if (action === "sign-in" || action === "sign-up") {
      const returnTo = safePath(request.nextUrl.searchParams.get("return_to"));
      const redirectUri = options.redirectUri ?? `${request.nextUrl.origin}${basePath}/callback`;
      const started = await auth.signIn({ redirectUri, signUp: action === "sign-up" });
      const response = NextResponse.redirect(started.url);
      response.cookies.set(
        PENDING,
        JSON.stringify({
          state: started.state,
          verifier: started.codeVerifier,
          returnTo,
          redirectUri,
        }),
        cookieOptions(secure, 600, basePath),
      );
      return response;
    }

    if (action === "callback") {
      const params = request.nextUrl.searchParams;
      let pending:
        | { state: string; verifier: string; returnTo: string; redirectUri: string }
        | undefined;
      try {
        pending = JSON.parse(request.cookies.get(PENDING)?.value ?? "");
      } catch {
        pending = undefined;
      }
      const fail = (reason: string) => {
        const response = NextResponse.redirect(
          new URL(`/?auth_error=${encodeURIComponent(reason)}`, request.url),
        );
        response.cookies.delete({ name: PENDING, path: basePath });
        return response;
      };
      // The state must match what this browser started, and the response must
      // come from our own issuer (not a look-alike).
      if (!pending || params.get("state") !== pending.state) return fail("invalid_state");
      const iss = params.get("iss");
      if (iss && iss !== auth.issuer) return fail("wrong_issuer");
      const code = params.get("code");
      if (!code) return fail(params.get("error") ?? "access_denied");
      let tokens: Tokens;
      try {
        tokens = await auth.exchangeCode(code, pending.verifier, pending.redirectUri);
      } catch (error) {
        return fail(error instanceof AuthError ? error.code : "server_error");
      }
      const response = NextResponse.redirect(new URL(safePath(pending.returnTo), request.url));
      response.cookies.delete({ name: PENDING, path: basePath });
      setTokens(response, tokens, secure);
      return response;
    }

    return new Response("Not found", { status: 404 });
  }

  async function POST(request: NextRequest): Promise<Response> {
    const action = request.nextUrl.pathname.slice(basePath.length).replace(/^\/+/, "");
    if (action !== "sign-out") return new Response("Not found", { status: 404 });
    // Only this site's own pages may sign people out.
    const origin = request.headers.get("origin");
    if (origin && origin !== request.nextUrl.origin)
      return new Response("Forbidden", { status: 403 });
    const refreshToken = request.cookies.get(REFRESH)?.value;
    if (refreshToken)
      await getClient()
        .revoke(refreshToken)
        .catch(() => undefined);
    const response = NextResponse.redirect(
      new URL(safePath(options.afterSignOut), request.url),
      303,
    );
    clearTokens(response);
    return response;
  }

  // ------------------------------------------------------------ proxy

  /** Keeps tokens fresh on every request and sends signed-out people to sign in. */
  async function proxy(request: NextRequest): Promise<NextResponse> {
    const { pathname, search } = request.nextUrl;
    if (pathname.startsWith(basePath)) return NextResponse.next();
    const secure = request.nextUrl.protocol === "https:";
    const auth = getClient();
    let token = request.cookies.get(ACCESS)?.value;
    const refreshToken = request.cookies.get(REFRESH)?.value;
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
      const url = new URL(`${basePath}/sign-in`, request.url);
      url.searchParams.set("return_to", `${pathname}${search}`);
      const response = NextResponse.redirect(url);
      if (ended) clearTokens(response);
      return response;
    }
    if (refreshed && token) {
      // Hand the fresh token to this request as well as the browser.
      request.cookies.set(ACCESS, token);
      const response = NextResponse.next({ request: { headers: request.headers } });
      setTokens(response, refreshed, secure);
      return response;
    }
    const response = NextResponse.next();
    if (ended) clearTokens(response);
    return response;
  }

  // ------------------------------------------------------------ server components

  /** The signed-in user's ids and claims, or null. */
  async function auth(): Promise<AuthState | null> {
    const store = await cookies();
    let token = store.get(ACCESS)?.value;
    const client = getClient();
    if (stale(token)) {
      const refreshToken = store.get(REFRESH)?.value;
      if (!refreshToken) return null;
      try {
        const tokens = await client.refresh(refreshToken);
        token = tokens.accessToken;
        try {
          store.set(
            ACCESS,
            token,
            cookieOptions(process.env.NODE_ENV === "production", THIRTY_DAYS),
          );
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
