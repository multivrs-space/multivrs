import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authUserIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { signOutAuthUser } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; authUserId: string }>;
}

/** End every session this person has. */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const authUserId = authUserIdSchema.parse(raw.authUserId);
    return ok(await signOutAuthUser(userId, appId, authUserId));
  } catch (error) {
    return fail(error);
  }
}
