import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { realtimeTokenSchema } from "@/lib/schemas/storage.schemas";
import { projectFromKey } from "@/lib/services/project-key.service";
import { realtimeToken } from "@/lib/services/realtime.service";

/** A pass for one person, asked for by the project's own server. */
export async function POST(request: NextRequest) {
  try {
    const actor = await projectFromKey(request);
    const input = await parseBody(request, realtimeTokenSchema);
    return ok(await realtimeToken(actor, input));
  } catch (error) {
    return fail(error);
  }
}
