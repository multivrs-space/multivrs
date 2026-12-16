import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { schemaOutlineOf } from "@/lib/services/project-database-editor.service";
import { postgresFailure } from "../postgres-failure";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Tables and their columns, for the SQL editor's suggestions. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    return ok(await schemaOutlineOf(await requireUserId(), databaseId));
  } catch (error) {
    return postgresFailure(error) ?? fail(error);
  }
}
