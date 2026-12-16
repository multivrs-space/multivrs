import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseIdSchema,
  databaseQuerySchema,
} from "@/lib/schemas/database.schemas";
import { queryDatabase } from "@/lib/services/project-database.service";
import { postgresFailure } from "../postgres-failure";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  let sql: string | undefined;
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    ({ sql } = await parseBody(request, databaseQuerySchema));
    return ok(await queryDatabase(await requireUserId(), databaseId, sql));
  } catch (error) {
    return postgresFailure(error, sql) ?? fail(error);
  }
}
