import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationIdSchema,
  inviteToAuthOrganizationSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  inviteToAuthOrganization,
  listAuthOrganizationInvitations,
} from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const id = authOrganizationIdSchema.parse(raw.organizationId);
    return ok(await listAuthOrganizationInvitations(userId, appId, id));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const id = authOrganizationIdSchema.parse(raw.organizationId);
    const body = inviteToAuthOrganizationSchema.parse(await request.json());
    return ok(await inviteToAuthOrganization(userId, appId, id, body));
  } catch (error) {
    return fail(error);
  }
}
