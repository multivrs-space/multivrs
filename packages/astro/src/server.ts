// Multivrs Auth for Astro, on pages made for each request (output: "server",
// or `export const prerender = false`).
//
//   // src/lib/auth.ts
//   import { multivrsAuth } from "@multivrs/astro";
//   export const auth = multivrsAuth({ protect: ["/dashboard"] });
//
//   // src/middleware.ts: answers /api/auth/*, keeps sign-ins fresh, and guards
//   // the protected paths. Beside middleware of yours: sequence(auth.onRequest, …).
//   import { auth } from "./lib/auth";
//   export const onRequest = auth.onRequest;
//
//   // src/env.d.ts
//   declare namespace App {
//     interface Locals { auth: import("@multivrs/astro").AuthState | null }
//   }
//
//   // astro.config.mjs: your site's address, or Astro refuses to sign people out.
//   security: { allowedDomains: [{ hostname: "acme.com" }, { hostname: "localhost" }] },
//
//   // In a page
//   const session = Astro.locals.auth; // { userId, sessionId, claims, token } or null
//
//   <div id="user"></div>
//   <script>
//     import { createMultivrs } from "@multivrs/astro";
//     createMultivrs().show("user-button", document.querySelector("#user")!);
//   </script>
//
// Islands in React, Vue or Svelte use @multivrs/react, /vue or /svelte.
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Astro doesn't put .env in the server's environment: pass them in from
// astro:env/server, or start it with them set.
// Your database, files, realtime and email are at @multivrs/astro/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import { type AuthState, createWebAuth, type WebAuthOptions } from "@multivrs/auth/web";
import type { APIContext, MiddlewareHandler } from "astro";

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

export type AstroAuthOptions = WebAuthOptions;

/** The signed-in user's ids, claims and token, or null. The same as `locals.auth`. */
export const getAuth = ({ locals }: Pick<APIContext, "locals">): AuthState | null =>
  (locals as { auth?: AuthState | null }).auth ?? null;

export function multivrsAuth(options: AstroAuthOptions = {}) {
  const web = createWebAuth(options);

  /** Sign-in routes, fresh tokens, protected paths and `locals.auth`, in one. */
  const onRequest: MiddlewareHandler = (context, next) => {
    const locals = context.locals as { auth: AuthState | null };
    locals.auth = null;
    // A page made while building is the same for everyone.
    if (context.isPrerendered) return next();
    return web.through(context.request, (state) => {
      locals.auth = state;
      return next();
    });
  };

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(context: Pick<APIContext, "locals">): Promise<User | null> {
    return web.userOf(getAuth(context));
  }

  return {
    onRequest,
    currentUser,
    /** The underlying client, for the users and sessions APIs. */
    get client() {
      return web.client;
    },
    paths: web.paths,
  };
}
