import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationIdSchema,
  authTeamIdSchema,
  authUserIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { setAuthTeamMember } from "@/lib/services/auth-groups.service";

interface RouteParams {
  params: Promise<{
    appId: string;
    organizationId: string;
    teamId: string;
    memberId: string;
  }>;
}

export async function PUT(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const organizationId = authOrganizationIdSchema.parse(raw.organizationId);
    const teamId = authTeamIdSchema.parse(raw.teamId);
    const memberId = authUserIdSchema.parse(raw.memberId);
    const of = { appId, organizationId, userId };
    await setAuthTeamMember(of, teamId, memberId, true);
    return ok({ inside: true });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const organizationId = authOrganizationIdSchema.parse(raw.organizationId);
    const teamId = authTeamIdSchema.parse(raw.teamId);
    const memberId = authUserIdSchema.parse(raw.memberId);
    const of = { appId, organizationId, userId };
    await setAuthTeamMember(of, teamId, memberId, false);
    return ok({ inside: false });
  } catch (error) {
    return fail(error);
  }
}
