// Multivrs Auth for Next.js (App Router).
//
//   // lib/auth.ts
//   import { multivrsAuth } from "@multivrs/nextjs";
//   export const { handlers, proxy, auth, currentUser, paths } = multivrsAuth({
//     protect: ["/dashboard"],
//   });
//
//   // app/api/auth/[...auth]/route.ts
//   import { handlers } from "@/lib/auth";
//   export const { GET, POST } = handlers;
//
//   // proxy.ts (Next needs the function declared here, not re-exported)
//   import type { NextRequest } from "next/server";
//   import { proxy as authProxy } from "@/lib/auth";
//   export default function proxy(request: NextRequest) {
//     return authProxy(request);
//   }
//
//   // In any server component, route handler or server action:
//   const session = await auth(); // { userId, sessionId, claims, token } or null
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/nextjs/data,
// /storage, /realtime and /mail.

import type { ActiveOrganization } from "@multivrs/auth";
import type { AuthState } from "@multivrs/auth/next";

export type { ActiveOrganization, User } from "@multivrs/auth";
export {
  AuthError,
  allows,
  type HookAnswer,
  type HookRequest,
  type LogEntry,
  verifyHook,
  verifyLogs,
  verifyWebhook,
  type WebhookEvent,
} from "@multivrs/auth";
export {
  type AuthState,
  multivrsAuth,
  type NextAuthOptions,
} from "@multivrs/auth/next";

/**
 * Who is signed in, for <MultivrsProvider initialSession={…}> so the first
 * render already knows. Only the ids go to the browser, never the token.
 */
export function initialSession(state: Pick<AuthState, "userId" | "sessionId" | "claims"> | null): {
  userId: string;
  sessionId: string;
  isGuest: boolean;
  organization: ActiveOrganization | null;
  actor: string | null;
} | null {
  if (!state) return null;
  return {
    userId: state.userId,
    sessionId: state.sessionId,
    isGuest: state.claims.guest === true,
    organization: state.claims.org ?? null,
    actor: state.claims.act?.sub ?? null,
  };
}
