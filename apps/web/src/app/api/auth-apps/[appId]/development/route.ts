import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { authAppIdSchema } from "@/lib/schemas/auth-app.schemas";
import { addAuthDevelopment } from "@/lib/services/auth-app.service";

/** Give an app without a development environment one. */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ appId: string }> },
) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    return ok(await addAuthDevelopment(userId, appId), 201);
  } catch (error) {
    return fail(error);
  }
}
