import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authDeliveryIdSchema,
  authWebhookIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { resendAuthWebhook } from "@/lib/services/auth-webhook.service";

interface RouteParams {
  params: Promise<{ appId: string; webhookId: string; deliveryId: string }>;
}

export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const webhookId = authWebhookIdSchema.parse(raw.webhookId);
    const deliveryId = authDeliveryIdSchema.parse(raw.deliveryId);
    await resendAuthWebhook(userId, appId, webhookId, deliveryId);
    return ok({ sent: true }, 202);
  } catch (error) {
    return fail(error);
  }
}
