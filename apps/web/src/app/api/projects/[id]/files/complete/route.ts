import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { filePathSchema } from "@/lib/schemas/storage.schemas";
import {
  completeUpload,
  projectActor,
} from "@/lib/services/file-storage.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { pathname } = await parseBody(request, filePathSchema);
    const { id } = await params;
    const actor = await projectActor(await requireUserId(), id, "update");
    return ok(await completeUpload(actor, pathname));
  } catch (error) {
    return fail(error);
  }
}
