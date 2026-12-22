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
import { AuthError } from "@multivrs/auth";
import { type AuthState, createWebAuth, type WebAuthOptions } from "@multivrs/auth/web";
import type { Context, MiddlewareHandler } from "hono";

export { allows, verifyWebhook, type WebhookEvent } from "@multivrs/auth";
export type { AuthState, User };
export { AuthError };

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
  const isAuthPath = (pathname: string) =>
    pathname === web.basePath || pathname.startsWith(`${web.basePath}/`);

  /** Sign-in routes, fresh tokens, protected paths and `c.get("auth")`, in one. */
  const middleware: MiddlewareHandler<{ Variables: MultivrsVariables }> = async (c, next) => {
    const request = c.req.raw;
    const { pathname, search } = new URL(request.url);
    if (isAuthPath(pathname)) return web.handle(request);

    const session = await web.session(request);
    if (!session.state && web.isProtected(pathname)) {
      const headers = new Headers({ location: web.signInUrl(request, `${pathname}${search}`) });
      for (const cookie of session.cookies) headers.append("set-cookie", cookie);
      return new Response(null, { status: 307, headers });
    }
    c.set("auth", session.state);
    await next();
    // A refreshed token, or a session that ended elsewhere.
    if (session.cookies.length) {
      const response = new Response(c.res.body, c.res);
      for (const cookie of session.cookies) response.headers.append("set-cookie", cookie);
      c.res = response;
    }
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
