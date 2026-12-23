import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { liveTableSchema } from "@/lib/schemas/database-api.schemas";
import { setDatabaseLiveTable } from "@/lib/services/project-database-api.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Let apps watch one table's rows, or stop. */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    await setDatabaseLiveTable(
      userId,
      id,
      await parseBody(request, liveTableSchema),
    );
    return ok({ saved: true });
  } catch (error) {
    return fail(error);
  }
}
