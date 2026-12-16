import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseIdSchema,
  databaseRowDeleteSchema,
  databaseRowInsertSchema,
  databaseRowUpdateSchema,
} from "@/lib/schemas/database.schemas";
import {
  deleteRowsOf,
  insertRowOf,
  updateRowOf,
} from "@/lib/services/project-database-editor.service";
import { postgresFailure } from "../../../../postgres-failure";

interface RouteParams {
  params: Promise<{ databaseId: string; schema: string; table: string }>;
}

async function target(params: RouteParams["params"]) {
  const { databaseId, schema, table } = await params;
  return {
    userId: await requireUserId(),
    databaseId: databaseIdSchema.parse(databaseId),
    schema,
    table,
  };
}

/** Add a row; returns it as Postgres stored it. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { userId, databaseId, schema, table } = await target(params);
    const { values } = await parseBody(request, databaseRowInsertSchema);
    return ok(
      { row: await insertRowOf(userId, databaseId, schema, table, values) },
      201,
    );
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}

/** Change one row by its primary key; returns it as Postgres stored it. */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { userId, databaseId, schema, table } = await target(params);
    const { key, values } = await parseBody(request, databaseRowUpdateSchema);
    return ok({
      row: await updateRowOf(userId, databaseId, schema, table, key, values),
    });
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}

/** Delete rows by primary key, all or none. */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { userId, databaseId, schema, table } = await target(params);
    const { keys } = await parseBody(request, databaseRowDeleteSchema);
    return ok(await deleteRowsOf(userId, databaseId, schema, table, keys));
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}
