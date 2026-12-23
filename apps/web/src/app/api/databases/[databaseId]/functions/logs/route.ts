import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { functionLogsSchema } from "@/lib/schemas/database-functions.schemas";
import { askDatabaseFunctions } from "@/lib/services/project-database-functions.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** The latest first; `before` asks for the ones before that. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const asked = functionLogsSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    const wanted = new URLSearchParams();
    for (const [name, value] of Object.entries(asked)) {
      if (value !== undefined) wanted.set(name, String(value));
    }
    return ok(await askDatabaseFunctions(userId, id, "GET", `/logs?${wanted}`));
  } catch (error) {
    return fail(error);
  }
}
