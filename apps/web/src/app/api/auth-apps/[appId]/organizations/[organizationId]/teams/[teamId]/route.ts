import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationIdSchema,
  authTeamIdSchema,
  authTeamSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  deleteAuthTeam,
  renameAuthTeam,
} from "@/lib/services/auth-groups.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string; teamId: string }>;
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const organizationId = authOrganizationIdSchema.parse(raw.organizationId);
    const teamId = authTeamIdSchema.parse(raw.teamId);
    const of = { appId, organizationId, userId };
    const body = await parseBody(request, authTeamSchema);
    return ok(await renameAuthTeam(of, teamId, body));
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
    const of = { appId, organizationId, userId };
    await deleteAuthTeam(of, teamId);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
