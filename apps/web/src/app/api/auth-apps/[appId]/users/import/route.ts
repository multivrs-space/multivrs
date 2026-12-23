import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  importAuthUsersSchema,
} from "@/lib/schemas/auth-app.schemas";
import { importAuthUsers } from "@/lib/services/auth-outside.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const body = await parseBody(request, importAuthUsersSchema);
    return ok(await importAuthUsers(userId, appId, body));
  } catch (error) {
    return fail(error);
  }
}
