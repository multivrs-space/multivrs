import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseCreateTableSchema,
  databaseIdSchema,
} from "@/lib/schemas/database.schemas";
import { listTablesOf } from "@/lib/services/project-database.service";
import { createTableOf } from "@/lib/services/project-database-editor.service";
import { postgresFailure } from "../postgres-failure";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    return ok(await listTablesOf(await requireUserId(), databaseId));
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    const input = await parseBody(request, databaseCreateTableSchema);
    return ok(
      await createTableOf(
        await requireUserId(),
        databaseId,
        input.schema,
        input.name,
        input.columns,
      ),
      201,
    );
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}
