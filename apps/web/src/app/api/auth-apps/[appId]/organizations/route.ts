import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationSearchSchema,
  createAuthOrganizationSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  createAuthOrganization,
  listAuthOrganizations,
} from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const search = authOrganizationSearchSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await listAuthOrganizations(userId, appId, search));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const body = createAuthOrganizationSchema.parse(await request.json());
    return ok(await createAuthOrganization(userId, appId, body));
  } catch (error) {
    return fail(error);
  }
}
