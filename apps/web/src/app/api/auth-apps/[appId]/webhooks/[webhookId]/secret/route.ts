import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authWebhookIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { authWebhookSecret } from "@/lib/services/auth-webhook.service";

interface RouteParams {
  params: Promise<{ appId: string; webhookId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const webhookId = authWebhookIdSchema.parse(raw.webhookId);
    return ok(await authWebhookSecret(userId, appId, webhookId, false));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const webhookId = authWebhookIdSchema.parse(raw.webhookId);
    return ok(await authWebhookSecret(userId, appId, webhookId, true));
  } catch (error) {
    return fail(error);
  }
}
