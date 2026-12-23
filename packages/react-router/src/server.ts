// Multivrs Auth for React Router (framework mode).
//
//   // app/auth.server.ts
//   import { multivrsAuth } from "@multivrs/react-router";
//   export const auth = multivrsAuth({ protect: ["/dashboard"] });
//
//   // app/root.tsx: keeps sign-ins fresh and guards the protected paths.
//   export const middleware = [auth.middleware];
//   export const loader = ({ context }) => ({ session: initialSession(getAuth(context)) });
//   // …and around <Outlet />:
//   <MultivrsProvider initialSession={loaderData.session}>
//
//   // app/routes/api.auth.$.ts: sign-in, sign-up, callback, sign-out.
//   import { auth } from "~/auth.server";
//   export const loader = auth.handlers.loader;
//   export const action = auth.handlers.action;
//
//   // In any loader or action:
//   const session = getAuth(context); // { userId, sessionId, claims, token } or null
//
// On React Router 7, turn on future.v8_middleware in react-router.config.ts.
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/react-router/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import {
  type AuthState,
  createWebAuth,
  type WebAuthOptions,
  withCookies,
} from "@multivrs/auth/web";
import {
  createContext,
  type MiddlewareFunction,
  type RouterContextProvider,
  redirectDocument,
} from "react-router";

export {
  AuthError,
  allows,
  type HookAnswer,
  type HookRequest,
  type LogEntry,
  type User,
  verifyHook,
  verifyLogs,
  verifyWebhook,
  type WebhookEvent,
} from "@multivrs/auth";
export { initialSession } from "@multivrs/auth/web";
export type { AuthState };

export type ReactRouterAuthOptions = WebAuthOptions;

/** Where the middleware keeps who is signed in: `context.get(authContext)`. */
export const authContext = createContext<AuthState | null>(null);

/** The signed-in user's ids, claims and token, or null. */
export const getAuth = (context: Readonly<RouterContextProvider>): AuthState | null =>
  context.get(authContext);

export function multivrsAuth(options: ReactRouterAuthOptions = {}) {
  const web = createWebAuth(options);

  /** Fresh tokens, protected paths and `getAuth(context)`, in your root route. */
  const middleware: MiddlewareFunction<Response> = async ({ context, request }, next) => {
    const { pathname, search } = new URL(request.url);
    if (web.isAuthPath(pathname)) return next();

    const { cookies, state } = await web.session(request);
    if (!state && web.isProtected(pathname)) {
      // The sign-in routes aren't pages of the app, so the browser loads them.
      const away = redirectDocument(web.signInUrl(request, `${pathname}${search}`), 307);
      return withCookies(away, cookies);
    }
    context.set(authContext, state);
    return withCookies(await next(), cookies);
  };

  const answer = ({ request }: { request: Request }) => web.handle(request);
  /** For the route at /api/auth/*. */
  const handlers = { action: answer, loader: answer };

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(context: Readonly<RouterContextProvider>): Promise<User | null> {
    return web.userOf(getAuth(context));
  }

  return {
    middleware,
    handlers,
    currentUser,
    /** The underlying client, for the users and sessions APIs. */
    get client() {
      return web.client;
    },
    paths: web.paths,
  };
}
