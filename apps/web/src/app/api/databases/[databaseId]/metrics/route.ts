import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  databaseIdSchema,
  databaseMetricsRangeSchema,
} from "@/lib/schemas/database.schemas";
import { databaseMetricsOf } from "@/lib/services/project-database-usage.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const databaseId = databaseIdSchema.parse((await params).databaseId);
    const range = databaseMetricsRangeSchema.parse(
      request.nextUrl.searchParams.get("range"),
    );
    return ok(
      await databaseMetricsOf(await requireUserId(), databaseId, range),
    );
  } catch (error) {
    return fail(error);
  }
}
