// Multivrs Auth for Fastify.
//
//   import Fastify from "fastify";
//   import { multivrsAuth } from "@multivrs/fastify";
//
//   const auth = multivrsAuth({ protect: ["/dashboard"] });
//   const app = Fastify();
//   // Answers /api/auth/*, keeps sign-ins fresh, and guards the protected paths.
//   await app.register(auth.plugin);
//   app.get("/dashboard", (request) => `Signed in as ${request.auth?.userId}`);
//
// Behind a proxy or load balancer, make the app with { trustProxy: true } so
// sign-in links use your public https address.
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/fastify/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import { type AuthState, createWebAuth, type WebAuthOptions } from "@multivrs/auth/web";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { send, toWebRequest } from "./web";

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

export type FastifyAuthOptions = WebAuthOptions;

declare module "fastify" {
  interface FastifyRequest {
    /** The signed-in user's ids, claims and token, or null. */
    auth: AuthState | null;
  }
}

/** The signed-in user's ids, claims and token, or null. */
export const getAuth = (request: FastifyRequest): AuthState | null => request.auth ?? null;

/** A step of the sign-in form. Read here, before any parser of yours. */
async function bodyOf(request: FastifyRequest): Promise<unknown> {
  const type = request.headers["content-type"] ?? "";
  if (request.method !== "POST" || !type.startsWith("application/json")) return undefined;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request.raw) {
    size += part.length;
    if (size > 16_384) return "";
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function multivrsAuth(options: FastifyAuthOptions = {}) {
  const web = createWebAuth(options);

  /** Sign-in routes, fresh tokens, protected paths and `request.auth`, in one. */
  async function plugin(app: FastifyInstance): Promise<void> {
    app.decorateRequest("auth", null);
    app.addHook("onRequest", async (request, reply) => {
      const asked = toWebRequest(request);
      const { pathname, search } = new URL(asked.url);
      if (web.isAuthPath(pathname)) {
        return send(reply, await web.handle(asked, await bodyOf(request)));
      }
      const session = await web.session(asked);
      // A refreshed token, or a session that ended elsewhere.
      for (const cookie of session.cookies) reply.header("set-cookie", cookie);
      if (!session.state && web.isProtected(pathname)) {
        return reply.redirect(web.signInUrl(asked, `${pathname}${search}`), 307);
      }
      request.auth = session.state;
    });
    // So these paths exist. The hook above has answered by now.
    for (const url of [web.basePath, `${web.basePath}/*`]) {
      app.route({
        handler: (_, reply) => reply.callNotFound(),
        method: ["GET", "POST"],
        url,
      });
    }
  }
  // For the whole app, not only for what's registered inside the plugin.
  Object.assign(plugin, { [Symbol.for("skip-override")]: true });

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(request: FastifyRequest): Promise<User | null> {
    return web.userOf(getAuth(request));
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
