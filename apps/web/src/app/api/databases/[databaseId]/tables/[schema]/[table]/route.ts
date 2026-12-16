import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseFiltersSchema,
  databaseIdSchema,
  databaseSortSchema,
} from "@/lib/schemas/database.schemas";
import {
  dropTableOf,
  readTableOf,
} from "@/lib/services/project-database-editor.service";
import { postgresFailure } from "../../../postgres-failure";

interface RouteParams {
  params: Promise<{ databaseId: string; schema: string; table: string }>;
}

function json(value: string | null) {
  if (!value) return [];
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return [];
  }
}

/** ?page=0&size=100&filters=[…]&sort=[…], the last two as JSON. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { databaseId, schema, table } = await params;
    const query = request.nextUrl.searchParams;
    const page = Number(query.get("page") ?? 0);
    const size = Number(query.get("size") ?? 100);
    return ok(
      await readTableOf(
        await requireUserId(),
        databaseIdSchema.parse(databaseId),
        schema,
        table,
        {
          page: Number.isInteger(page) ? page : 0,
          size: Number.isInteger(size) ? size : 100,
          filters: databaseFiltersSchema.parse(json(query.get("filters"))),
          sort: databaseSortSchema.parse(json(query.get("sort"))),
        },
      ),
    );
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const { databaseId, schema, table } = await params;
    await dropTableOf(
      await requireUserId(),
      databaseIdSchema.parse(databaseId),
      schema,
      table,
    );
    return ok({ dropped: true });
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}
