import type { NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { warmBuildMachine } from "@/lib/services/build-warmup.service";

const warmSchema = z.union([
  z.object({ account: z.string().min(1).max(100) }),
  z.object({ projectId: z.string().min(1).max(100) }),
]);

/** A deploy screen opened: get the build machine booting now. */
export async function POST(request: NextRequest) {
  try {
    const userId = await requireUserId();
    await warmBuildMachine(userId, await parseBody(request, warmSchema));
    return ok({ warming: true }, 202);
  } catch (error) {
    return fail(error);
  }
}
