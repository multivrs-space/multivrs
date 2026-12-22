import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { domainProjectOptions } from "@/lib/services/domain.service";

/** An account's projects, for choosing one. */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireUserId();
    const account = request.nextUrl.searchParams.get("account") ?? "";
    return ok(await domainProjectOptions(userId, account));
  } catch (error) {
    return fail(error);
  }
}
