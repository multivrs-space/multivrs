import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { databaseBackupsOf } from "@/lib/services/project-database-backup.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    return ok(await databaseBackupsOf(await requireUserId(), databaseId));
  } catch (error) {
    return fail(error);
  }
}
