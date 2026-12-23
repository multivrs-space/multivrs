import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { createCollection } from "@/lib/databases/documents";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { createCollectionSchema } from "@/lib/schemas/database-documents.schemas";
import {
  documentsLogin,
  getDatabaseCollections,
} from "@/lib/services/project-database-documents.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Every collection, with its rules and indexes. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await getDatabaseCollections(userId, id));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const { name } = await parseBody(request, createCollectionSchema);
    await createCollection(await documentsLogin(userId, id, "update"), name);
    return ok({ name }, 201);
  } catch (error) {
    return fail(error);
  }
}
