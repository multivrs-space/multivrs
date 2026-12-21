import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { fileUrlSchema } from "@/lib/schemas/storage.schemas";
import { fileUrl, projectActor } from "@/lib/services/file-storage.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { expiresIn, pathname } = await parseBody(request, fileUrlSchema);
    const { id } = await params;
    const actor = await projectActor(await requireUserId(), id, "read");
    return ok(await fileUrl(actor, pathname, expiresIn));
  } catch (error) {
    return fail(error);
  }
}
