// Multivrs Auth for SvelteKit.
//
//   // src/lib/server/auth.ts
//   import { multivrsAuth } from "@multivrs/sveltekit";
//   export const auth = multivrsAuth({ protect: ["/dashboard"] });
//
//   // src/hooks.server.ts: answers /api/auth/*, keeps sign-ins fresh, and
//   // guards the protected paths. Beside hooks of yours: sequence(auth.handle, …).
//   import { auth } from "$lib/server/auth";
//   export const handle = auth.handle;
//
//   // src/app.d.ts
//   import type { AuthState } from "@multivrs/sveltekit";
//   declare global {
//     namespace App {
//       interface Locals { auth: AuthState | null }
//     }
//   }
//
//   // src/routes/+layout.server.ts
//   import { initialSession } from "@multivrs/sveltekit";
//   export const load = ({ locals }) => ({ session: initialSession(locals.auth) });
//
//   <!-- src/routes/+layout.svelte -->
//   import { provideMultivrs } from "@multivrs/sveltekit";
//   let { data, children } = $props();
//   provideMultivrs({ initialSession: data.session });
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Those are read from the server's environment: in development, start it with
// them set, or pass them in from $env/dynamic/private.
// Your database, files, realtime and email are at @multivrs/sveltekit/data,
// /storage, /realtime and /mail.

import type { User } from "@multivrs/auth";
import { type AuthState, createWebAuth, type WebAuthOptions } from "@multivrs/auth/web";
import { type Handle, type RequestEvent, redirect } from "@sveltejs/kit";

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

export type SvelteKitAuthOptions = WebAuthOptions;

/** The signed-in user's ids, claims and token, or null. The same as `locals.auth`. */
export const getAuth = ({ locals }: Pick<RequestEvent, "locals">): AuthState | null =>
  (locals as { auth?: AuthState | null }).auth ?? null;

export function multivrsAuth(options: SvelteKitAuthOptions = {}) {
  const web = createWebAuth(options);

  /** Sign-in routes, fresh tokens, protected paths and `locals.auth`, in one. */
  const handle: Handle = async ({ event, resolve }) => {
    const { pathname, search } = event.url;
    if (web.isAuthPath(pathname)) return web.handle(event.request);

    const { changes, state } = await web.session(event.request);
    // A refreshed token, or a session that ended elsewhere.
    for (const { name, settings, value } of changes) {
      event.cookies.set(name, value, { path: "/", ...settings });
    }
    // Thrown, so that moving between pages without a reload obeys it as well.
    if (!state && web.isProtected(pathname)) {
      redirect(307, web.signInUrl(event.request, `${pathname}${search}`));
    }
    (event.locals as { auth: AuthState | null }).auth = state;
    return resolve(event);
  };

  /** The signed-in user's full profile from Auth (needs the secret key), or null. */
  async function currentUser(event: Pick<RequestEvent, "locals">): Promise<User | null> {
    return web.userOf(getAuth(event));
  }

  return {
    handle,
    currentUser,
    /** The underlying client, for the users and sessions APIs. */
    get client() {
      return web.client;
    },
    paths: web.paths,
  };
}
