import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authHookKindSchema,
} from "@/lib/schemas/auth-app.schemas";
import { authHookSecret } from "@/lib/services/auth-outside.service";

interface RouteParams {
  params: Promise<{ appId: string; kind: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const kind = authHookKindSchema.parse(raw.kind);
    return ok(await authHookSecret(userId, appId, kind, false));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const kind = authHookKindSchema.parse(raw.kind);
    return ok(await authHookSecret(userId, appId, kind, true));
  } catch (error) {
    return fail(error);
  }
}
