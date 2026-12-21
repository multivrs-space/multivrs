import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authProviderCredentialsSchema,
  authProviderSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  removeAuthProvider,
  saveAuthProvider,
} from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string; provider: string }>;
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const provider = authProviderSchema.parse(raw.provider);
    const credentials = await parseBody(request, authProviderCredentialsSchema);
    await saveAuthProvider(userId, appId, provider, credentials);
    return ok({ saved: true });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const provider = authProviderSchema.parse(raw.provider);
    return ok(await removeAuthProvider(userId, appId, provider));
  } catch (error) {
    return fail(error);
  }
}
