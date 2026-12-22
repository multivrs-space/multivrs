import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authDomainSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  checkAuthDomain,
  getAuthDomain,
  removeAuthDomain,
  setAuthDomain,
} from "@/lib/services/auth-domain.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    return ok(await getAuthDomain(userId, appId));
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const { domain } = await parseBody(request, authDomainSchema);
    return ok(await setAuthDomain(userId, appId, domain));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    return ok(await checkAuthDomain(userId, appId));
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    await removeAuthDomain(userId, appId);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
