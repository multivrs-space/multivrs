import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authUserIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { resetAuthUserTwoFactor } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; authUserId: string }>;
}

/** Turn two-factor off for someone who is locked out. */
export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const authUserId = authUserIdSchema.parse(raw.authUserId);
    await resetAuthUserTwoFactor(userId, appId, authUserId);
    return ok({ reset: true });
  } catch (error) {
    return fail(error);
  }
}
