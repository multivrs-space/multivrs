import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { resumeDatabase } from "@/lib/services/project-database-lifecycle.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Start a paused database again. */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    await resumeDatabase(await requireUserId(), databaseId);
    return ok({ resumed: true });
  } catch (error) {
    return fail(error);
  }
}
