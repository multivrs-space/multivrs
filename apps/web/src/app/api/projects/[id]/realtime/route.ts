import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { projectActor } from "@/lib/services/file-storage.service";
import { realtimeUsage } from "@/lib/services/realtime.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/** What the project's account sends, against its plan. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const actor = await projectActor(await requireUserId(), id, "read");
    return ok(await realtimeUsage(actor));
  } catch (error) {
    return fail(error);
  }
}
