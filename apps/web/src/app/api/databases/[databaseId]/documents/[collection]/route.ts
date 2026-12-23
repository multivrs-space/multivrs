import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  deleteCollection,
  listDocuments,
  updateCollection,
} from "@/lib/databases/documents";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import {
  collectionNameSchema,
  updateCollectionSchema,
} from "@/lib/schemas/database-documents.schemas";
import { documentsLogin } from "@/lib/services/project-database-documents.service";

interface RouteParams {
  params: Promise<{ databaseId: string; collection: string }>;
}

async function open({ params }: RouteParams, access: "read" | "update") {
  const userId = await requireUserId();
  const { collection, databaseId } = await params;
  const name = collectionNameSchema.parse(collection);
  const id = databaseIdSchema.parse(databaseId);
  return { login: await documentsLogin(userId, id, access), name };
}

/** A page of its documents, newest first, or the one with `id`. */
export async function GET(request: NextRequest, context: RouteParams) {
  try {
    const { login, name } = await open(context, "read");
    const { searchParams } = request.nextUrl;
    return ok(
      await listDocuments(login, name, {
        after: searchParams.get("after") ?? undefined,
        id: searchParams.get("id") ?? undefined,
      }),
    );
  } catch (error) {
    return fail(error);
  }
}

/** Change its rules or its schema. */
export async function PATCH(request: NextRequest, context: RouteParams) {
  try {
    const { login, name } = await open(context, "update");
    const changes = await parseBody(request, updateCollectionSchema);
    await updateCollection(login, name, changes);
    return ok({ saved: true });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, context: RouteParams) {
  try {
    const { login, name } = await open(context, "update");
    await deleteCollection(login, name);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
