import "server-only";
import type { z } from "zod";
import type {
  AuthHook,
  AuthHookKind,
  AuthHookTest,
  AuthImportResult,
  AuthLogStream,
} from "@/features/dashboard/types/auth-app.types";
import { authAdmin, authAdminResponse } from "@/lib/auth-apps/admin-client";
import { prisma } from "@/lib/prisma";
import type {
  importAuthUsersSchema,
  saveAuthHookSchema,
  saveAuthLogStreamSchema,
} from "@/lib/schemas/auth-app.schemas";
import { requireAuthApp } from "./auth-app.service";

/**
 * What an Auth app shares with systems of the customer's own: servers it asks
 * before letting someone in, copies of its log, and people brought over. Only
 * people who can change the app reach any of it.
 */
async function call<T>(
  userId: string,
  appId: string,
  part: string,
  method?: "DELETE" | "GET" | "POST" | "PUT",
  body?: unknown,
  seconds?: number,
): Promise<T> {
  await requireAuthApp(userId, appId, "update");
  return authAdmin<T>(`/apps/${appId}${part}`, {
    actor: userId,
    body,
    method,
    seconds,
  });
}

export function listAuthHooks(
  userId: string,
  appId: string,
): Promise<{ data: AuthHook[] }> {
  return call(userId, appId, "/hooks");
}

/** The secret comes back once, when it's new. */
export function saveAuthHook(
  userId: string,
  appId: string,
  kind: AuthHookKind,
  body: z.infer<typeof saveAuthHookSchema>,
): Promise<{ secret: string | null }> {
  return call(userId, appId, `/hooks/${kind}`, "PUT", body);
}

export function removeAuthHook(
  userId: string,
  appId: string,
  kind: AuthHookKind,
): Promise<void> {
  return call(userId, appId, `/hooks/${kind}`, "DELETE");
}

/** The signing secret; with `replace`, a new one and the old stops working. */
export function authHookSecret(
  userId: string,
  appId: string,
  kind: AuthHookKind,
  replace: boolean,
): Promise<{ secret: string }> {
  const method = replace ? "POST" : "GET";
  return call(userId, appId, `/hooks/${kind}/secret`, method);
}

export function testAuthHook(
  userId: string,
  appId: string,
  kind: AuthHookKind,
): Promise<AuthHookTest> {
  return call(userId, appId, `/hooks/${kind}/test`, "POST");
}

export function authLogStream(
  userId: string,
  appId: string,
): Promise<{ stream: AuthLogStream | null }> {
  return call(userId, appId, "/log-stream");
}

export function saveAuthLogStream(
  userId: string,
  appId: string,
  body: z.infer<typeof saveAuthLogStreamSchema>,
): Promise<{ secret: string | null }> {
  return call(userId, appId, "/log-stream", "PUT", body);
}

export function removeAuthLogStream(
  userId: string,
  appId: string,
): Promise<void> {
  return call(userId, appId, "/log-stream", "DELETE");
}

export function authLogStreamSecret(
  userId: string,
  appId: string,
): Promise<{ secret: string }> {
  return call(userId, appId, "/log-stream/secret");
}

export function testAuthLogStream(
  userId: string,
  appId: string,
): Promise<{ ok: boolean; error?: string }> {
  return call(userId, appId, "/log-stream/test", "POST", undefined, 20);
}

/** The app's log as a sheet, newest first, passed on as it arrives. */
export async function authLogsFile(
  userId: string,
  appId: string,
): Promise<ReadableStream<Uint8Array> | null> {
  await requireAuthApp(userId, appId, "update");
  const response = await authAdminResponse(`/apps/${appId}/logs.csv`, {
    actor: userId,
    seconds: 60,
  });
  return response.body;
}

export function importAuthUsers(
  userId: string,
  appId: string,
  body: z.infer<typeof importAuthUsersSchema>,
): Promise<AuthImportResult> {
  return call(userId, appId, "/users/import", "POST", body, 60);
}

/** A link that signs the person asking in as one of the app's users. */
export async function actAsAuthUser(
  userId: string,
  appId: string,
  authUserId: string,
  minutes: number,
): Promise<{ url: string }> {
  await requireAuthApp(userId, appId, "update");
  const person = await prisma.user.findUnique({
    select: { email: true },
    where: { id: userId },
  });
  const { url } = await authAdmin<{ url: string }>(
    `/apps/${appId}/users/${authUserId}/act-as`,
    {
      actor: userId,
      // The app's own pages and logs show this one.
      body: {
        actor: person?.email.slice(0, 100) ?? userId,
        session_minutes: minutes,
      },
      method: "POST",
    },
  );
  return { url };
}
