import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authEmailSenderSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  getAuthEmailSender,
  removeAuthEmailSender,
  saveAuthEmailSender,
} from "@/lib/services/auth-email.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    return ok(await getAuthEmailSender(userId, appId));
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const input = await parseBody(request, authEmailSenderSchema);
    return ok(await saveAuthEmailSender(userId, appId, input));
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    await removeAuthEmailSender(userId, appId);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
