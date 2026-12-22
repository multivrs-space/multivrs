import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authWebhookIdSchema,
  updateAuthWebhookSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  deleteAuthWebhook,
  updateAuthWebhook,
} from "@/lib/services/auth-webhook.service";

interface RouteParams {
  params: Promise<{ appId: string; webhookId: string }>;
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const webhookId = authWebhookIdSchema.parse(raw.webhookId);
    const input = await parseBody(request, updateAuthWebhookSchema);
    await updateAuthWebhook(userId, appId, webhookId, input);
    return ok({ updated: true });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const webhookId = authWebhookIdSchema.parse(raw.webhookId);
    await deleteAuthWebhook(userId, appId, webhookId);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
