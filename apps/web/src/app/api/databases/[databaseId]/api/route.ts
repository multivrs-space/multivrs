import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import {
  disableDatabaseApi,
  enableDatabaseApi,
  getDatabaseApi,
} from "@/lib/services/project-database-api.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** The automatic API: its keys, and who may do what with each table. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await getDatabaseApi(userId, id));
  } catch (error) {
    return fail(error);
  }
}

/** Turn it on. Answers with the secret key, this once. */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await enableDatabaseApi(userId, id), 201);
  } catch (error) {
    return fail(error);
  }
}

/** Turn it off. */
export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    await disableDatabaseApi(userId, id);
    return ok({ enabled: false });
  } catch (error) {
    return fail(error);
  }
}
