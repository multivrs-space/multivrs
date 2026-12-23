// Multivrs Auth for Hono.
//
//   import { Hono } from "hono";
//   import { multivrsAuth, getAuth } from "@multivrs/hono";
//
//   const auth = multivrsAuth({ protect: ["/dashboard"] });
//   const app = new Hono();
//   // Answers /api/auth/*, keeps sign-ins fresh, and guards the protected paths.
//   app.use(auth.middleware);
//   app.get("/dashboard", (c) => c.text(`Signed in as ${getAuth(c)?.userId}`));
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/hono/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import { type AuthState, createWebAuth, type WebAuthOptions } from "@multivrs/auth/web";
import type { Context, MiddlewareHandler } from "hono";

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

export type HonoAuthOptions = WebAuthOptions;

/** What the middleware adds to each request's context. */
export interface MultivrsVariables {
  auth: AuthState | null;
}

/** The signed-in user's ids, claims and token, or null. */
export function getAuth(c: Context): AuthState | null {
  return (c.get("auth" as never) as AuthState | null | undefined) ?? null;
}

export function multivrsAuth(options: HonoAuthOptions = {}) {
  const web = createWebAuth(options);

  /** Sign-in routes, fresh tokens, protected paths and `c.get("auth")`, in one. */
  const middleware: MiddlewareHandler<{ Variables: MultivrsVariables }> = async (c, next) => {
    const response = await web.through(c.req.raw, async (state) => {
      c.set("auth", state);
      await next();
      return c.res;
    });
    if (response !== c.res) c.res = response;
  };

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(c: Context): Promise<User | null> {
    return web.userOf(getAuth(c));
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
