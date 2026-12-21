import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { tableRulesSchema } from "@/lib/schemas/database-api.schemas";
import { setDatabaseApiRules } from "@/lib/services/project-database-api.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Set who may do what with one table. */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    await setDatabaseApiRules(
      userId,
      id,
      await parseBody(request, tableRulesSchema),
    );
    return ok({ saved: true });
  } catch (error) {
    return fail(error);
  }
}
