import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { authAppIdSchema } from "@/lib/schemas/auth-app.schemas";
import { authLogStreamSecret } from "@/lib/services/auth-outside.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    return ok(await authLogStreamSecret(userId, appId));
  } catch (error) {
    return fail(error);
  }
}
