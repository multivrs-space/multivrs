import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseBackupSchema,
  databaseIdSchema,
} from "@/lib/schemas/database.schemas";
import { restoreBackup } from "@/lib/services/project-database-backup.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    const { key } = await parseBody(request, databaseBackupSchema);
    return ok(await restoreBackup(await requireUserId(), databaseId, key), 201);
  } catch (error) {
    return fail(error);
  }
}
