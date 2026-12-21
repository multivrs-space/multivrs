import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authUserBannedSchema,
  authUserIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { setAuthUserBanned } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; authUserId: string }>;
}

/** A ban also signs them out everywhere. */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const authUserId = authUserIdSchema.parse(raw.authUserId);
    const { banned } = await parseBody(request, authUserBannedSchema);
    await setAuthUserBanned(userId, appId, authUserId, banned);
    return ok({ banned });
  } catch (error) {
    return fail(error);
  }
}
