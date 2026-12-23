import type { NextRequest } from "next/server";
import { requireInternalWorkflowRequest } from "@/lib/api/internal-workflow-auth";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { databaseIdSchema } from "@/lib/schemas/database-api.schemas";
import {
  databaseHasFunctions,
  databasesWithFunctions,
} from "@/lib/services/project-database-api.service";

/** Asked by the database API service: whose schedules are there to keep? */
export async function GET(request: NextRequest) {
  try {
    requireInternalWorkflowRequest(request);
    return ok(await databasesWithFunctions());
  } catch (error) {
    return fail(error);
  }
}

/** Told by it: functions were deployed to this database. */
export async function POST(request: NextRequest) {
  try {
    requireInternalWorkflowRequest(request);
    const { databaseId } = await parseBody(request, databaseIdSchema);
    await databaseHasFunctions(databaseId);
    return ok(null);
  } catch (error) {
    return fail(error);
  }
}
