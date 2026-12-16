import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseIdSchema,
  databaseNewColumnSchema,
} from "@/lib/schemas/database.schemas";
import {
  addColumnOf,
  dropColumnOf,
} from "@/lib/services/project-database-editor.service";
import { postgresFailure } from "../../../../postgres-failure";

interface RouteParams {
  params: Promise<{ databaseId: string; schema: string; table: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { databaseId, schema, table } = await params;
    const column = await parseBody(request, databaseNewColumnSchema);
    await addColumnOf(
      await requireUserId(),
      databaseIdSchema.parse(databaseId),
      schema,
      table,
      column,
    );
    return ok({ added: column.name }, 201);
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}

/** ?name=column */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { databaseId, schema, table } = await params;
    const name = request.nextUrl.searchParams.get("name") ?? "";
    await dropColumnOf(
      await requireUserId(),
      databaseIdSchema.parse(databaseId),
      schema,
      table,
      name,
    );
    return ok({ dropped: name });
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}
