import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  addDevelopmentDatabaseSchema,
  databaseIdSchema,
} from "@/lib/schemas/database.schemas";
import { addDevelopmentDatabase } from "@/lib/services/project-database-lifecycle.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Add the Development side of a database. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    const { copyTables } = await parseBody(
      request,
      addDevelopmentDatabaseSchema,
    );
    const userId = await requireUserId();
    return ok(
      await addDevelopmentDatabase(userId, databaseId, copyTables),
      201,
    );
  } catch (error) {
    return fail(error);
  }
}
