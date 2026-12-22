import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authWebhookIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { listAuthWebhookDeliveries } from "@/lib/services/auth-webhook.service";

interface RouteParams {
  params: Promise<{ appId: string; webhookId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const webhookId = authWebhookIdSchema.parse(raw.webhookId);
    return ok(await listAuthWebhookDeliveries(userId, appId, webhookId));
  } catch (error) {
    return fail(error);
  }
}
