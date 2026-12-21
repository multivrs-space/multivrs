import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authInvitationIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { removeAuthInvitation } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; invitationId: string }>;
}

/** Take someone off the waitlist, or withdraw their invitation. */
export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const invitationId = authInvitationIdSchema.parse(raw.invitationId);
    await removeAuthInvitation(userId, appId, invitationId);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
