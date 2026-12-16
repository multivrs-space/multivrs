import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseIdSchema,
  databaseLogRangeSchema,
} from "@/lib/schemas/database.schemas";
import { databaseLogsOf } from "@/lib/services/project-database-logs.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    const range = databaseLogRangeSchema.parse(
      request.nextUrl.searchParams.get("range"),
    );
    return ok(await databaseLogsOf(await requireUserId(), databaseId, range));
  } catch (error) {
    return fail(error);
  }
}
