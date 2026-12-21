import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { authAppIdSchema } from "@/lib/schemas/auth-app.schemas";
import { rotateAuthSigningKey } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

/** Sign new tokens with a new key; tokens already out stay valid. */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    await rotateAuthSigningKey(userId, appId);
    return ok({ rotated: true });
  } catch (error) {
    return fail(error);
  }
}
