import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { getDatabaseFunctions } from "@/lib/services/project-database-functions.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** What's deployed to it now. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await getDatabaseFunctions(userId, id));
  } catch (error) {
    return fail(error);
  }
}
