import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { runFunctionSchema } from "@/lib/schemas/database-functions.schemas";
import { askDatabaseFunctions } from "@/lib/services/project-database-functions.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export const maxDuration = 90;

/** Run one now, as nobody or as a person you name. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const input = await parseBody(request, runFunctionSchema);
    const value = await askDatabaseFunctions(
      userId,
      id,
      "POST",
      `/run/${encodeURIComponent(input.name)}`,
      { args: input.args, auth: input.as ? { sub: input.as } : null },
    );
    return ok({ value });
  } catch (error) {
    return fail(error);
  }
}
