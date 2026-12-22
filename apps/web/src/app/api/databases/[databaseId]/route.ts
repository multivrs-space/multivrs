import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseIdSchema,
  updateDatabaseSchema,
} from "@/lib/schemas/database.schemas";
import { connectProject } from "@/lib/services/project-connections.service";
import {
  deleteProjectDatabase,
  moveDatabaseToProject,
} from "@/lib/services/project-database.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Change its project, and connect it there if they want. */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const { connect, projectId } = await parseBody(
      request,
      updateDatabaseSchema,
    );
    const { databaseId, leftProjectId } = await moveDatabaseToProject(
      userId,
      id,
      projectId,
    );
    return ok({
      connections:
        connect && projectId
          ? await connectProject(userId, projectId, {
              databaseId,
              databaseLeft: leftProjectId,
            })
          : null,
    });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    await deleteProjectDatabase(await requireUserId(), databaseId);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
