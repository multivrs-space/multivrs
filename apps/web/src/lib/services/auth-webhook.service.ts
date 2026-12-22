import "server-only";
import type { z } from "zod";
import type {
  AuthWebhook,
  AuthWebhookDelivery,
} from "@/features/dashboard/types/auth-app.types";
import { authAdmin } from "@/lib/auth-apps/admin-client";
import type {
  createAuthWebhookSchema,
  updateAuthWebhookSchema,
} from "@/lib/schemas/auth-app.schemas";
import { requireAuthApp } from "./auth-app.service";

/** An Auth app's webhooks. Only people who can change the app reach them. */
async function path(userId: string, appId: string, rest = "") {
  await requireAuthApp(userId, appId, "update");
  return `/apps/${appId}/webhooks${rest}`;
}

export async function listAuthWebhooks(
  userId: string,
  appId: string,
): Promise<{ data: AuthWebhook[]; events: string[] }> {
  return authAdmin(await path(userId, appId), { actor: userId });
}

export async function createAuthWebhook(
  userId: string,
  appId: string,
  input: z.infer<typeof createAuthWebhookSchema>,
): Promise<{ id: string; secret: string }> {
  return authAdmin(await path(userId, appId), {
    actor: userId,
    body: input,
    method: "POST",
  });
}

export async function updateAuthWebhook(
  userId: string,
  appId: string,
  webhookId: string,
  input: z.infer<typeof updateAuthWebhookSchema>,
): Promise<void> {
  await authAdmin(await path(userId, appId, `/${webhookId}`), {
    actor: userId,
    body: input,
    method: "PATCH",
  });
}

export async function deleteAuthWebhook(
  userId: string,
  appId: string,
  webhookId: string,
): Promise<void> {
  await authAdmin(await path(userId, appId, `/${webhookId}`), {
    actor: userId,
    method: "DELETE",
  });
}

/** The signing secret; with `replace`, a new one and the old stops working. */
export async function authWebhookSecret(
  userId: string,
  appId: string,
  webhookId: string,
  replace: boolean,
): Promise<{ secret: string }> {
  return authAdmin(await path(userId, appId, `/${webhookId}/secret`), {
    actor: userId,
    method: replace ? "POST" : "GET",
  });
}

export async function listAuthWebhookDeliveries(
  userId: string,
  appId: string,
  webhookId: string,
): Promise<AuthWebhookDelivery[]> {
  const { data } = await authAdmin<{ data: AuthWebhookDelivery[] }>(
    await path(userId, appId, `/${webhookId}/deliveries`),
    { actor: userId },
  );
  return data;
}

export async function testAuthWebhook(
  userId: string,
  appId: string,
  webhookId: string,
): Promise<void> {
  await authAdmin(await path(userId, appId, `/${webhookId}/test`), {
    actor: userId,
    method: "POST",
  });
}

export async function resendAuthWebhook(
  userId: string,
  appId: string,
  webhookId: string,
  deliveryId: string,
): Promise<void> {
  await authAdmin(
    await path(userId, appId, `/${webhookId}/deliveries/${deliveryId}/resend`),
    { actor: userId, method: "POST" },
  );
}
