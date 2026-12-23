import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOrganizationDomainIdSchema,
  authOrganizationIdSchema,
} from "@/lib/schemas/auth-app.schemas";
import { verifyAuthOrganizationDomain } from "@/lib/services/auth-groups.service";

interface RouteParams {
  params: Promise<{ appId: string; organizationId: string; domainId: string }>;
}

export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const organizationId = authOrganizationIdSchema.parse(raw.organizationId);
    const domainId = authOrganizationDomainIdSchema.parse(raw.domainId);
    const of = { appId, organizationId, userId };
    return ok(await verifyAuthOrganizationDomain(of, domainId));
  } catch (error) {
    return fail(error);
  }
}
