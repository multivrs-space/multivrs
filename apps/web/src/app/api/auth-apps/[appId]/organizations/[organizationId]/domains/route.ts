import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  addAuthOrganizationDomainSchema,
  authAppIdSchema,
  authOrganizationIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  addAuthOrganizationDomain,
  listAuthOrganizationDomains,
} from "@/lib/services/auth-groups.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const organizationId = authOrganizationIdSchema.parse(raw.organizationId);
    const of = { appId, organizationId, userId };
    return ok(await listAuthOrganizationDomains(of));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const organizationId = authOrganizationIdSchema.parse(raw.organizationId);
    const of = { appId, organizationId, userId };
    const body = await parseBody(request, addAuthOrganizationDomainSchema);
    return ok(await addAuthOrganizationDomain(of, body));
  } catch (error) {
    return fail(error);
  }
}
