import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { authAppIdSchema } from "@/lib/schemas/auth-app.schemas";
import { copyAuthSettings } from "@/lib/services/auth-app.service";

/** Put this environment's settings on the app's other one. */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ appId: string }> },
) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    return ok(await copyAuthSettings(userId, appId));
  } catch (error) {
    return fail(error);
  }
}
