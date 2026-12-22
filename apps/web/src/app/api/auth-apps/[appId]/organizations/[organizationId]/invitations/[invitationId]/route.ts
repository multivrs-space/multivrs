import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationIdSchema,
  authOrganizationInvitationIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { removeAuthOrganizationInvitation } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{
    appId: string;
    organizationId: string;
    invitationId: string;
  }>;
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const id = authOrganizationIdSchema.parse(raw.organizationId);
    const invitation = authOrganizationInvitationIdSchema.parse(
      raw.invitationId,
    );
    await removeAuthOrganizationInvitation(userId, appId, id, invitation);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
