import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { deleteQueryOf } from "@/lib/services/project-database-editor.service";

interface RouteParams {
  params: Promise<{ databaseId: string; queryId: string }>;
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const { databaseId, queryId } = await params;
    await deleteQueryOf(
      await requireUserId(),
      databaseIdSchema.parse(databaseId),
      z.uuid().parse(queryId),
    );
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
