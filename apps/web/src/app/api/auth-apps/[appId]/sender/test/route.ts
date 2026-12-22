import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  testAuthEmailSenderSchema,
} from "@/lib/schemas/auth-app.schemas";
import { testAuthEmailSender } from "@/lib/services/auth-email.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const raw = await params;
    const appId = authAppIdSchema.parse(raw.appId);
    const { to } = await parseBody(request, testAuthEmailSenderSchema);
    await testAuthEmailSender(userId, appId, to);
    return ok({ sent: true });
  } catch (error) {
    return fail(error);
  }
}
