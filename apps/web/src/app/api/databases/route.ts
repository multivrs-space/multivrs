import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { createDatabaseSchema } from "@/lib/schemas/database.schemas";
import { connectProject } from "@/lib/services/project-connections.service";
import { createProjectDatabase } from "@/lib/services/project-database.service";

export async function POST(request: NextRequest) {
  try {
    const input = await parseBody(request, createDatabaseSchema);
    const userId = await requireUserId();
    const database = await createProjectDatabase(userId, input);
    // Asking for its variable is how the form says to connect it.
    if (input.projectId && input.environmentKey) {
      await connectProject(userId, input.projectId, {
        databaseId: database.id,
      });
    }
    return ok(database, 201);
  } catch (error) {
    return fail(error);
  }
}
