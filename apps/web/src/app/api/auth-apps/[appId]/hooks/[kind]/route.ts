import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authHookKindSchema,
  saveAuthHookSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  removeAuthHook,
  saveAuthHook,
} from "@/lib/services/auth-outside.service";

interface RouteParams {
  params: Promise<{ appId: string; kind: string }>;
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const kind = authHookKindSchema.parse(raw.kind);
    const body = await parseBody(request, saveAuthHookSchema);
    return ok(await saveAuthHook(userId, appId, kind, body));
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const kind = authHookKindSchema.parse(raw.kind);
    await removeAuthHook(userId, appId, kind);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
