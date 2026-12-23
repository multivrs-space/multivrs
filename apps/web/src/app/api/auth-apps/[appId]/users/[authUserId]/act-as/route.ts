import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  actAsAuthUserSchema,
  authAppIdSchema,
  authUserIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { actAsAuthUser } from "@/lib/services/auth-outside.service";

interface RouteParams {
  params: Promise<{ appId: string; authUserId: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const authUserId = authUserIdSchema.parse(raw.authUserId);
    const body = await parseBody(request, actAsAuthUserSchema);
    return ok(await actAsAuthUser(userId, appId, authUserId, body.minutes));
  } catch (error) {
    return fail(error);
  }
}
