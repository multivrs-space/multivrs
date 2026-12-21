import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authOverviewQuerySchema,
} from "@/lib/schemas/auth-app.schemas";
import { authAppOverview } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const { by } = authOverviewQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await authAppOverview(userId, appId, by));
  } catch (error) {
    return fail(error);
  }
}
