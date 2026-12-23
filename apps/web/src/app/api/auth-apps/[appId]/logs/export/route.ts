import type { NextRequest } from "next/server";
import { fail } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { authAppIdSchema } from "@/lib/schemas/auth-app.schemas";
import { authLogsFile } from "@/lib/services/auth-outside.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

/** The log as a file to open in a spreadsheet. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    return new Response(await authLogsFile(userId, appId), {
      headers: {
        "cache-control": "no-store",
        "content-disposition": 'attachment; filename="auth-logs.csv"',
        "content-type": "text/csv; charset=utf-8",
      },
    });
  } catch (error) {
    return fail(error);
  }
}
