import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { apiSignInSchema } from "@/lib/schemas/database-api.schemas";
import { setDatabaseApiSignIn } from "@/lib/services/project-database-api.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** Choose whose sign-ins the API trusts. */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    await setDatabaseApiSignIn(
      userId,
      id,
      await parseBody(request, apiSignInSchema),
    );
    return ok({ saved: true });
  } catch (error) {
    return fail(error);
  }
}
