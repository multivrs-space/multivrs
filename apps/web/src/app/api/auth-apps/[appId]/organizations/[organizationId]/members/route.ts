import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationIdSchema,
  authOrganizationSearchSchema,
} from "@/lib/schemas/auth-app.schemas";
import { listAuthOrganizationMembers } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const id = authOrganizationIdSchema.parse(raw.organizationId);
    const search = authOrganizationSearchSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await listAuthOrganizationMembers(userId, appId, id, search));
  } catch (error) {
    return fail(error);
  }
}
