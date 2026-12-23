import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { deleteDocument, saveDocument } from "@/lib/databases/documents";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import {
  collectionNameSchema,
  deleteDocumentSchema,
  saveDocumentSchema,
} from "@/lib/schemas/database-documents.schemas";
import { documentsLogin } from "@/lib/services/project-database-documents.service";

interface RouteParams {
  params: Promise<{ databaseId: string; collection: string }>;
}

async function open({ params }: RouteParams) {
  const userId = await requireUserId();
  const { collection, databaseId } = await params;
  const name = collectionNameSchema.parse(collection);
  const id = databaseIdSchema.parse(databaseId);
  return { login: await documentsLogin(userId, id, "update"), name };
}

/** Add a document, or save a changed one. */
export async function PUT(request: NextRequest, context: RouteParams) {
  try {
    const { login, name } = await open(context);
    const input = await parseBody(request, saveDocumentSchema);
    return ok(await saveDocument(login, name, input));
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: NextRequest, context: RouteParams) {
  try {
    const { login, name } = await open(context);
    const input = await parseBody(request, deleteDocumentSchema);
    await deleteDocument(login, name, input.id);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
