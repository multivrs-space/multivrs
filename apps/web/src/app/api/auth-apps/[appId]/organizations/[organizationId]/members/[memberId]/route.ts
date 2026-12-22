import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationIdSchema,
  authOrganizationRoleSchema,
  authUserIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { changeAuthOrganizationMember } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string; memberId: string }>;
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const id = authOrganizationIdSchema.parse(raw.organizationId);
    const member = authUserIdSchema.parse(raw.memberId);
    const { role } = authOrganizationRoleSchema.parse(await request.json());
    await changeAuthOrganizationMember(userId, appId, id, member, role);
    return ok({ role });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const id = authOrganizationIdSchema.parse(raw.organizationId);
    const member = authUserIdSchema.parse(raw.memberId);
    await changeAuthOrganizationMember(userId, appId, id, member, null);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
