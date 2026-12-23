// Multivrs Auth for swift-rust.
//
//   // src/proxy.ts: keeps sign-ins fresh and guards the protected paths.
//   import { multivrsProxy } from "@multivrs/swift-rust";
//   export default multivrsProxy({ protect: ["/dashboard"] });
//
//   // src/app/api/auth/[action]/route.ts: sign-in, sign-up, callback, sign-out.
//   export { GET, POST } from "@multivrs/swift-rust/handlers";
//
//   // In any page or layout:
//   import { auth } from "@multivrs/swift-rust";
//   const session = await auth(); // { userId, sessionId, claims, token } or null
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY,
// and MULTIVRS_AUTH_SIGN_IN_URL=/sign-in once you have a page with <SignIn /> on it.
// For settings beyond those (another sign-in path, a custom fetch), make one
// instance with multivrsAuth({ ... }) and use its handlers, proxy and auth.
// Your database, files, realtime and email are at @multivrs/swift-rust/data,
// /storage, /realtime and /mail.

import type { ActiveOrganization, User } from "@multivrs/auth";
import { AuthError } from "@multivrs/auth";
import {
  type AuthState,
  type CookieChange,
  createWebAuth,
  type WebAuthOptions,
} from "@multivrs/auth/web";
import {
  useRouteRequest as currentRouteRequest,
  type RouteControl,
  type RouteHandlerContext,
  type RouteRequest,
} from "swift-rust/router";

export {
  allows,
  type HookAnswer,
  type HookRequest,
  type LogEntry,
  verifyHook,
  verifyLogs,
  verifyWebhook,
  type WebhookEvent,
} from "@multivrs/auth";
export type { ActiveOrganization, AuthState, User };
export { AuthError };
export type SwiftRustAuthOptions = WebAuthOptions;

/** Where proxy.ts leaves a freshly refreshed token for the page it lets through. */
const FRESH_TOKEN = "multivrsAuthToken";

declare module "swift-rust/router" {
  interface RouteLocalsMap {
    multivrsAuthToken: string;
  }
}

/** The cookie API of swift-rust versions that can set cookies from proxy.ts. */
interface WritableCookies {
  set(name: string, value: string, options: CookieChange["settings"]): void;
  delete(name: string, options: { path?: string; domain?: string }): void;
}

function canWrite(
  cookies: RouteRequest["cookies"],
): cookies is RouteRequest["cookies"] & WritableCookies {
  const jar = cookies as Partial<WritableCookies>;
  return typeof jar.set === "function" && typeof jar.delete === "function";
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 307, headers });
}

export function multivrsAuth(options: SwiftRustAuthOptions = {}) {
  const web = createWebAuth(options);
  const isAuthPath = (pathname: string) =>
    pathname === web.basePath || pathname.startsWith(`${web.basePath}/`);

  // ------------------------------------------------------------ route handler

  /** For src/app/api/auth/[action]/route.ts: sign-in, sign-up, callback, sign-out. */
  const handlers = {
    GET: ({ request }: Pick<RouteHandlerContext, "request">) => web.handle(request),
    // swift-rust has read the body by now, and hands over what it found.
    POST: ({ request, body }: Pick<RouteHandlerContext, "request"> & { body?: unknown }) =>
      web.handle(request, body),
  };

  // ------------------------------------------------------------ proxy

  /** For src/proxy.ts: keeps tokens fresh and sends signed-out people to sign in. */
  async function proxy(ctx: RouteRequest): Promise<RouteControl | undefined> {
    const { pathname, search } = ctx.url;
    if (isAuthPath(pathname)) return undefined;
    const session = await web.session(ctx.request);

    if (!session.state && web.isProtected(pathname)) {
      return {
        kind: "response",
        response: redirect(web.signInUrl(ctx.request, `${pathname}${search}`), session.cookies),
      };
    }
    if (session.changes.length === 0) return undefined;
    // A refresh or an ended session: the browser needs the new cookies, and
    // the page this request renders needs the new token.
    if (session.state) ctx.locals.set(FRESH_TOKEN, session.state.token);
    if (canWrite(ctx.cookies)) {
      for (const { name, value, settings } of session.changes) {
        if (settings.maxAge === 0) {
          ctx.cookies.delete(name, { path: settings.path ?? "/", domain: settings.domain });
        } else {
          ctx.cookies.set(name, value, { path: "/", ...settings });
        }
      }
      return undefined;
    }
    // This swift-rust can only read cookies here: hand them over on a quick
    // redirect back to the same page. Other methods go on with the fresh
    // token; the next page load saves it.
    if (ctx.method === "GET" || ctx.method === "HEAD") {
      return { kind: "response", response: redirect(`${pathname}${search}`, session.cookies) };
    }
    return undefined;
  }

  // ------------------------------------------------------------ pages

  /**
   * The signed-in user's ids and claims, or null. In pages and layouts it
   * reads the request being rendered; in route handlers pass the request.
   */
  async function auth(request?: Request): Promise<AuthState | null> {
    const route = request ? undefined : currentRouteRequest();
    const incoming = request ?? route?.request;
    if (!incoming) {
      throw new AuthError(
        "config",
        "auth() only knows the request while swift-rust renders a page. In route handlers, call auth(request).",
      );
    }
    const session = await web.session(incoming, route?.locals.get(FRESH_TOKEN));
    return session.state;
  }

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(request?: Request): Promise<User | null> {
    return web.userOf(await auth(request));
  }

  return {
    handlers,
    proxy,
    auth,
    currentUser,
    /** The underlying client, for the users and sessions APIs. */
    get client() {
      return web.client;
    },
    paths: web.paths,
  };
}

// ------------------------------------------------------------ from the environment

let shared: ReturnType<typeof multivrsAuth> | undefined;
/** The instance auth(), currentUser() and the route handlers share, set up from env. */
export function defaultAuth(): ReturnType<typeof multivrsAuth> {
  shared ??= multivrsAuth();
  return shared;
}

/**
 * For src/proxy.ts: `export default multivrsProxy({ protect: ["/dashboard"] })`.
 * Keeps sign-ins fresh on every page and sends signed-out people on protected
 * paths to sign in.
 */
export function multivrsProxy(
  options: Pick<SwiftRustAuthOptions, "protect" | "basePath" | "signInUrl" | "signUpUrl"> = {},
): (ctx: RouteRequest) => Promise<RouteControl | undefined> {
  return multivrsAuth(options).proxy;
}

/**
 * The signed-in user's ids and claims, or null. In pages and layouts it reads
 * the request being rendered; in route handlers pass the request.
 */
export function auth(request?: Request): Promise<AuthState | null> {
  return defaultAuth().auth(request);
}

/** The signed-in user's full profile (needs MULTIVRS_AUTH_SECRET_KEY), or null. */
export function currentUser(request?: Request): Promise<User | null> {
  return defaultAuth().currentUser(request);
}

/**
 * Who is signed in, for <MultivrsProvider initialSession={…}> so the first
 * render already knows. Only the ids go to the browser, never the token.
 */
export function initialSession(state: Pick<AuthState, "userId" | "sessionId" | "claims"> | null): {
  userId: string;
  sessionId: string;
  isGuest: boolean;
  organization: ActiveOrganization | null;
  actor: string | null;
} | null {
  if (!state) return null;
  return {
    userId: state.userId,
    sessionId: state.sessionId,
    isGuest: state.claims.guest === true,
    organization: state.claims.org ?? null,
    actor: state.claims.act?.sub ?? null,
  };
}
