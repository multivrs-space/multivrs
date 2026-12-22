import "server-only";
import type { z } from "zod";
import type {
  AuthEmailSender,
  AuthWording,
} from "@/features/dashboard/types/auth-app.types";
import { authAdmin } from "@/lib/auth-apps/admin-client";
import type { authEmailSenderSchema } from "@/lib/schemas/auth-app.schemas";
import { requireAuthApp } from "./auth-app.service";

/** An app's own mail server. Only people who can change the app reach it. */
export async function getAuthEmailSender(
  userId: string,
  appId: string,
): Promise<{ sender: AuthEmailSender | null }> {
  await requireAuthApp(userId, appId, "update");
  return authAdmin(`/apps/${appId}/sender`, { actor: userId });
}

export async function saveAuthEmailSender(
  userId: string,
  appId: string,
  input: z.infer<typeof authEmailSenderSchema>,
): Promise<{ sender: AuthEmailSender }> {
  await requireAuthApp(userId, appId, "update");
  return authAdmin(`/apps/${appId}/sender`, {
    actor: userId,
    body: input,
    method: "PUT",
  });
}

export async function removeAuthEmailSender(
  userId: string,
  appId: string,
): Promise<void> {
  await requireAuthApp(userId, appId, "update");
  await authAdmin<unknown>(`/apps/${appId}/sender`, {
    actor: userId,
    method: "DELETE",
  });
}

export async function testAuthEmailSender(
  userId: string,
  appId: string,
  to: string,
): Promise<void> {
  await requireAuthApp(userId, appId, "update");
  await authAdmin<unknown>(`/apps/${appId}/sender/test`, {
    actor: userId,
    body: { to },
    method: "POST",
  });
}

/** What our pages and emails already say in other languages. */
export async function builtInWords(
  userId: string,
  appId: string,
): Promise<{ words: AuthWording }> {
  await requireAuthApp(userId, appId, "read");
  return authAdmin("/words", { actor: userId });
}
