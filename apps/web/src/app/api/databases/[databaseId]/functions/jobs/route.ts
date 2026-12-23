import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { cancelFunctionJobSchema } from "@/lib/schemas/database-functions.schemas";
import { askDatabaseFunctions } from "@/lib/services/project-database-functions.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** What's waiting, running and finished. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await askDatabaseFunctions(userId, id, "GET", "/jobs"));
  } catch (error) {
    return fail(error);
  }
}

/** Cancel one that hasn't started. */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const job = await parseBody(request, cancelFunctionJobSchema);
    await askDatabaseFunctions(userId, id, "DELETE", `/jobs/${job.id}`);
    return ok(job);
  } catch (error) {
    return fail(error);
  }
}
