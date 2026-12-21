import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authUserIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { deleteAuthUser, getAuthUser } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; authUserId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const authUserId = authUserIdSchema.parse(raw.authUserId);
    return ok(await getAuthUser(userId, appId, authUserId));
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const authUserId = authUserIdSchema.parse(raw.authUserId);
    await deleteAuthUser(userId, appId, authUserId);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
