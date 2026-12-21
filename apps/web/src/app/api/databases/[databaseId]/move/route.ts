import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { moveToPaidServer } from "@/lib/services/project-database-lifecycle.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Move a free database to a server for accounts with the add-on. */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    await moveToPaidServer(await requireUserId(), databaseId);
    return ok({ moving: true });
  } catch (error) {
    return fail(error);
  }
}
