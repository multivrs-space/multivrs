import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  createAuthKeySchema,
} from "@/lib/schemas/auth-app.schemas";
import { createAuthKey, listAuthKeys } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    return ok(await listAuthKeys(userId, appId));
  } catch (error) {
    return fail(error);
  }
}

/** A new secret key, returned this once. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const { saveToProject } = await parseBody(request, createAuthKeySchema);
    return ok(await createAuthKey(userId, appId, saveToProject), 201);
  } catch (error) {
    return fail(error);
  }
}
