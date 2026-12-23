import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { rollBackFunctionsSchema } from "@/lib/schemas/database-functions.schemas";
import { askDatabaseFunctions } from "@/lib/services/project-database-functions.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await askDatabaseFunctions(userId, id, "GET", "/deployments"));
  } catch (error) {
    return fail(error);
  }
}

/** Go back to one that ran before. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const deployment = await parseBody(request, rollBackFunctionsSchema);
    await askDatabaseFunctions(
      userId,
      id,
      "POST",
      `/deployments/${deployment.id}/activate`,
    );
    return ok(deployment);
  } catch (error) {
    return fail(error);
  }
}
