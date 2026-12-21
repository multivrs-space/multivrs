import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authLogQuerySchema,
} from "@/lib/schemas/auth-app.schemas";
import { authAppLogs } from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const { kind, before } = authLogQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await authAppLogs(userId, appId, kind, before));
  } catch (error) {
    return fail(error);
  }
}
