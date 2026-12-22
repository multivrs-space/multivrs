import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  createAuthWebhookSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  createAuthWebhook,
  listAuthWebhooks,
} from "@/lib/services/auth-webhook.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    return ok(await listAuthWebhooks(userId, appId));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const input = await parseBody(request, createAuthWebhookSchema);
    return ok(await createAuthWebhook(userId, appId, input), 201);
  } catch (error) {
    return fail(error);
  }
}
