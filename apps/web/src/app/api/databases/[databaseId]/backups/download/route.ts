import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseBackupSchema,
  databaseIdSchema,
} from "@/lib/schemas/database.schemas";
import { backupDownloadUrl } from "@/lib/services/project-database-backup.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

/** A short-lived download link, made on request so it isn't stale. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    const { key } = await parseBody(request, databaseBackupSchema);
    return ok({
      url: await backupDownloadUrl(await requireUserId(), databaseId, key),
    });
  } catch (error) {
    return fail(error);
  }
}
