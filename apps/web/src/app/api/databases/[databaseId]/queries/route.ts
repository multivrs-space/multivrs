import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseIdSchema,
  databaseSavedQuerySchema,
} from "@/lib/schemas/database.schemas";
import {
  queriesOf,
  saveQueryOf,
} from "@/lib/services/project-database-editor.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** The person's saved queries and recent runs. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    return ok(await queriesOf(await requireUserId(), databaseId));
  } catch (error) {
    return fail(error);
  }
}

/** Save a query, or rename and change one saved before (with its id). */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    const input = await parseBody(request, databaseSavedQuerySchema);
    return ok(await saveQueryOf(await requireUserId(), databaseId, input));
  } catch (error) {
    return fail(error);
  }
}
