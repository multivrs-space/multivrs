import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { createDatabaseSchema } from "@/lib/schemas/database.schemas";
import { createProjectDatabase } from "@/lib/services/project-database.service";

export async function POST(request: NextRequest) {
  try {
    const input = await parseBody(request, createDatabaseSchema);
    return ok(await createProjectDatabase(await requireUserId(), input), 201);
  } catch (error) {
    return fail(error);
  }
}
