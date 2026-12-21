import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authUserSearchSchema,
} from "@/lib/schemas/auth-app.schemas";
import { searchAuthUsers } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const search = authUserSearchSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await searchAuthUsers(userId, appId, search));
  } catch (error) {
    return fail(error);
  }
}
