import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { projectActor } from "@/lib/services/file-storage.service";
import { realtimeToken } from "@/lib/services/realtime.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/** A pass to every channel, for trying realtime out in the dashboard. */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const actor = await projectActor(await requireUserId(), id, "update");
    return ok(
      await realtimeToken(actor, {
        user: "dashboard",
        listen: [],
        send: ["*"],
        expiresIn: 3_600,
      }),
    );
  } catch (error) {
    return fail(error);
  }
}
