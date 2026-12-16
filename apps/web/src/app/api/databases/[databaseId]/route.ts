import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { deleteProjectDatabase } from "@/lib/services/project-database.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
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
