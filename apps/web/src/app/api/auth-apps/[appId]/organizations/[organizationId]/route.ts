import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationIdSchema,
  updateAuthOrganizationSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  deleteAuthOrganization,
  updateAuthOrganization,
} from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string }>;
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const id = authOrganizationIdSchema.parse(raw.organizationId);
    const body = updateAuthOrganizationSchema.parse(await request.json());
    return ok(await updateAuthOrganization(userId, appId, id, body));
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
    await deleteAuthOrganization(userId, appId, id);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
