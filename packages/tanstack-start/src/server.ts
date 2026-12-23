// Multivrs Auth for TanStack Start.
//
//   // src/start.ts: answers /api/auth/*, keeps sign-ins fresh, and guards the
//   // protected paths when they're opened or asked for data.
//   import { multivrsAuth } from "@multivrs/tanstack-start";
//   import { createStart } from "@tanstack/react-start";
//
//   const auth = multivrsAuth({ protect: ["/dashboard"] });
//   export const startInstance = createStart(() => ({ requestMiddleware: [auth.middleware] }));
//
//   // In any server function or server route:
//   const whoAmI = createServerFn().handler(({ context }) => initialSession(context.auth));
//
//   // src/routes/__root.tsx, and then <MultivrsProvider initialSession={…}>
//   beforeLoad: async () => ({ session: await whoAmI() }),
//
//   // src/routes/dashboard.tsx, for people already on the site
//   beforeLoad: ({ context }) => {
//     if (!context.session) throw redirect({ href: "/api/auth/sign-in?return_to=/dashboard" });
//   },
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/tanstack-start/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import {
  type AuthState,
  createWebAuth,
  type WebAuthOptions,
  withCookies,
} from "@multivrs/auth/web";
import { createMiddleware } from "@tanstack/react-start";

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

export type TanStackStartAuthOptions = WebAuthOptions;

export function multivrsAuth(options: TanStackStartAuthOptions = {}) {
  const web = createWebAuth(options);

  /** Sign-in routes, fresh tokens, protected paths and `context.auth`, in one. */
  const middleware = createMiddleware().server(async ({ next, pathname, request }) => {
    if (web.isAuthPath(pathname)) return web.handle(request);
    const { cookies, state } = await web.session(request);
    if (!state && web.isProtected(pathname)) {
      const { search } = new URL(request.url);
      const location = web.signInUrl(request, `${pathname}${search}`);
      return withCookies(new Response(null, { headers: { location }, status: 307 }), cookies);
    }
    const result = await next({ context: { auth: state } });
    return { ...result, response: withCookies(result.response, cookies) };
  });

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(context: { auth: AuthState | null }): Promise<User | null> {
    return web.userOf(context.auth);
  }

  return {
    middleware,
    currentUser,
    /** The underlying client, for the users and sessions APIs. */
    get client() {
      return web.client;
    },
    paths: web.paths,
  };
}
