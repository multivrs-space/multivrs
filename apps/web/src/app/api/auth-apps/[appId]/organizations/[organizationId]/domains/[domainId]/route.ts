import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationDomainIdSchema,
  authOrganizationIdSchema,
  updateAuthOrganizationDomainSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  removeAuthOrganizationDomain,
  updateAuthOrganizationDomain,
} from "@/lib/services/auth-groups.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string; domainId: string }>;
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const organizationId = authOrganizationIdSchema.parse(raw.organizationId);
    const domainId = authOrganizationDomainIdSchema.parse(raw.domainId);
    const of = { appId, organizationId, userId };
    const body = await parseBody(request, updateAuthOrganizationDomainSchema);
    return ok(await updateAuthOrganizationDomain(of, domainId, body));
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
    const domainId = authOrganizationDomainIdSchema.parse(raw.domainId);
    const of = { appId, organizationId, userId };
    await removeAuthOrganizationDomain(of, domainId);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
