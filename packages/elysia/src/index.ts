// Multivrs Auth for Elysia.
//
//   import { Elysia } from "elysia";
//   import { multivrsAuth } from "@multivrs/elysia";
//
//   const auth = multivrsAuth({ protect: ["/dashboard"] });
//   new Elysia()
//     // Answers /api/auth/*, keeps sign-ins fresh, and guards the protected paths.
//     .use(auth.plugin)
//     .get("/dashboard", ({ auth }) => `Signed in as ${auth?.userId}`)
//     .listen(3000);
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/elysia/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import {
  type AuthState,
  createWebAuth,
  type WebAuthOptions,
  type WebSession,
} from "@multivrs/auth/web";
import { Elysia } from "elysia";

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
export type { AuthState };

export type ElysiaAuthOptions = WebAuthOptions;

export function multivrsAuth(options: ElysiaAuthOptions = {}) {
  const web = createWebAuth(options);
  const answer = ({ request }: { request: Request }) => web.handle(request);
  // Auth reads the body itself.
  const unread = { parse: "none" } as const;

  /** Sign-in routes, fresh tokens, protected paths and `auth` in every handler, in one. */
  const plugin = new Elysia({ name: "@multivrs/elysia", seed: web })
    .all(web.basePath, answer, unread)
    .all(`${web.basePath}/*`, answer, unread)
    .derive({ as: "global" }, async ({ request, set }) => {
      const { pathname } = new URL(request.url);
      const session: WebSession = web.isAuthPath(pathname)
        ? { changes: [], cookies: [], state: null }
        : await web.session(request);
      // A refreshed token, or a session that ended elsewhere.
      if (session.cookies.length) set.headers["set-cookie"] = session.cookies as never;
      return { auth: session.state };
    })
    .onBeforeHandle({ as: "global" }, ({ auth, request, set }) => {
      const { pathname, search } = new URL(request.url);
      if (auth || web.isAuthPath(pathname) || !web.isProtected(pathname)) return;
      set.status = 307;
      set.headers.location = web.signInUrl(request, `${pathname}${search}`);
      return "";
    });

  /** `currentUser(auth)`: the signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(auth: AuthState | null): Promise<User | null> {
    return web.userOf(auth);
  }

  return {
    plugin,
    currentUser,
    /** The underlying client, for the users and sessions APIs. */
    get client() {
      return web.client;
    },
    paths: web.paths,
  };
}
