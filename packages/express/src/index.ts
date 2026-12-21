// Multivrs Auth for Express.
//
//   import express from "express";
//   import { multivrsAuth, getAuth } from "@multivrs/express";
//
//   const auth = multivrsAuth({ protect: ["/dashboard"] });
//   const app = express();
//   // Answers /api/auth/*, keeps sign-ins fresh, and guards the protected paths.
//   app.use(auth.middleware);
//   app.get("/dashboard", (req, res) => res.send(`Signed in as ${getAuth(req)?.userId}`));
//
// Behind a proxy or load balancer, also call app.set("trust proxy", true) so
// sign-in links use your public https address.
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/express/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import { AuthError } from "@multivrs/auth";
import { type AuthState, createWebAuth, type WebAuthOptions } from "@multivrs/auth/web";
import type { Request as ExpressRequest, Response as ExpressResponse, NextFunction } from "express";

export type { AuthState, User };
export { AuthError };

export type ExpressAuthOptions = WebAuthOptions;

const AUTH = Symbol.for("multivrs.auth");

/** The signed-in user's ids, claims and token, or null. */
export function getAuth(req: ExpressRequest): AuthState | null {
  return (req as unknown as Record<symbol, AuthState | null | undefined>)[AUTH] ?? null;
}

/**
 * The parts of the Express request Auth reads, as a web Request. The body is
 * left out: none of the sign-in routes read one.
 */
function toWebRequest(req: ExpressRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const one of value) headers.append(name, one);
    else if (value !== undefined) headers.set(name, value);
  }
  // req.protocol honours "trust proxy"; the forwarded header then agrees.
  headers.set("x-forwarded-proto", req.protocol);
  const host = req.get("host") ?? "localhost";
  return new Request(`${req.protocol}://${host}${req.originalUrl}`, {
    method: req.method,
    headers,
  });
}

async function send(res: ExpressResponse, response: Response) {
  res.status(response.status);
  for (const [name, value] of response.headers) {
    if (name !== "set-cookie") res.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader("set-cookie", cookies);
  res.end(Buffer.from(await response.arrayBuffer()));
}

export function multivrsAuth(options: ExpressAuthOptions = {}) {
  const web = createWebAuth(options);
  const isAuthPath = (pathname: string) =>
    pathname === web.basePath || pathname.startsWith(`${web.basePath}/`);

  /** Sign-in routes, fresh tokens, protected paths and getAuth(req), in one. */
  function middleware(req: ExpressRequest, res: ExpressResponse, next: NextFunction) {
    const run = async () => {
      const request = toWebRequest(req);
      const { pathname, search } = new URL(request.url);
      if (isAuthPath(pathname)) return send(res, await web.handle(request));

      const session = await web.session(request);
      // A refreshed token, or a session that ended elsewhere.
      for (const cookie of session.cookies) res.append("set-cookie", cookie);
      if (!session.state && web.isProtected(pathname)) {
        return res.redirect(307, web.signInUrl(request, `${pathname}${search}`));
      }
      (req as unknown as Record<symbol, AuthState | null>)[AUTH] = session.state;
      next();
    };
    run().catch(next);
  }

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(req: ExpressRequest): Promise<User | null> {
    return web.userOf(getAuth(req));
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
