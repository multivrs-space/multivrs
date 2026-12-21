import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { projectKeySchema } from "@/lib/schemas/storage.schemas";
import {
  createProjectKey,
  listProjectKeys,
} from "@/lib/services/project-key.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    return ok(await listProjectKeys(await requireUserId(), (await params).id));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { name } = await parseBody(request, projectKeySchema);
    const userId = await requireUserId();
    return ok(await createProjectKey(userId, (await params).id, name), 201);
  } catch (error) {
    return fail(error);
  }
}
