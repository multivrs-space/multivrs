import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { replaceDatabaseApiSecret } from "@/lib/services/project-database-api.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Replace the secret key. Answers with the new one, this once. */
export async function POST(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await replaceDatabaseApiSecret(userId, id), 201);
  } catch (error) {
    return fail(error);
  }
}
