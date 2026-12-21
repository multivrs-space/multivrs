import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authAppSettingsPatchSchema,
} from "@/lib/schemas/auth-app.schemas";
import { updateAuthAppSettings } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

/** Change part of the settings; the rest stays as it is. */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const patch = await parseBody(request, authAppSettingsPatchSchema);
    return ok(await updateAuthAppSettings(userId, appId, patch));
  } catch (error) {
    return fail(error);
  }
}
