// Who is signed in, in your Nuxt app's server routes.
//
//   export default defineEventHandler(async (event) => {
//     const session = getAuth(event); // { userId, sessionId, claims, token } or null
//     if (!session) throw createError({ statusCode: 401 });
//     return { user: await currentUser(event) };
//   });

import type { User } from "@multivrs/auth";
import type { AuthState, WebAuth, WebAuthOptions } from "@multivrs/auth/web";
import type { H3Event } from "h3";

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

/** Settings for the sign-in routes. They're kept as JSON, so no functions here. */
export interface ServerOptions extends Omit<WebAuthOptions, "fetch" | "protect"> {
  /** Paths that need a signed-in user, by how they begin. */
  protect?: string[];
}

/** What the module's middleware leaves on each request. */
export interface OnEvent {
  auth: AuthState | null;
  web: WebAuth;
}

const found = (event: H3Event) => event.context.multivrs as OnEvent | undefined;

/** The signed-in user's ids, claims and token, or null. */
export const getAuth = (event: H3Event): AuthState | null => found(event)?.auth ?? null;

/** The signed-in user's full profile from Auth (needs the secret key), or null. */
export async function currentUser(event: H3Event): Promise<User | null> {
  const on = found(event);
  return on ? on.web.userOf(on.auth) : null;
}

/** The underlying client, for the users and sessions APIs. */
export function getClient(event: H3Event): WebAuth["client"] {
  const on = found(event);
  if (!on) throw new Error('Multivrs: add "@multivrs/nuxt" to modules in nuxt.config.ts.');
  return on.web.client;
}
