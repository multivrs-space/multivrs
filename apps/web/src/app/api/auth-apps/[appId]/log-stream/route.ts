import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  saveAuthLogStreamSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  authLogStream,
  removeAuthLogStream,
  saveAuthLogStream,
} from "@/lib/services/auth-outside.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    return ok(await authLogStream(userId, appId));
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const body = await parseBody(request, saveAuthLogStreamSchema);
    return ok(await saveAuthLogStream(userId, appId, body));
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    await removeAuthLogStream(userId, appId);
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}
