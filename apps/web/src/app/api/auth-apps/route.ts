import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { createAuthAppSchema } from "@/lib/schemas/auth-app.schemas";
import { createAuthApp } from "@/lib/services/auth-app.service";

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUserId();
    const input = await parseBody(request, createAuthAppSchema);
    return ok(await createAuthApp(userId, input), 201);
  } catch (error) {
    return fail(error);
  }
}
