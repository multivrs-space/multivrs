import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authKeyIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { revokeAuthKey } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; keyId: string }>;
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const keyId = authKeyIdSchema.parse(raw.keyId);
    await revokeAuthKey(userId, appId, keyId);
    return ok({ revoked: true });
  } catch (error) {
    return fail(error);
  }
}
