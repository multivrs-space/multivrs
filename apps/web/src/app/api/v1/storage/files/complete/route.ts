import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { filePathSchema } from "@/lib/schemas/storage.schemas";
import { completeUpload } from "@/lib/services/file-storage.service";
import { projectFromKey } from "@/lib/services/project-key.service";

export async function POST(request: NextRequest) {
  try {
    const actor = await projectFromKey(request);
    const { pathname } = await parseBody(request, filePathSchema);
    return ok(await completeUpload(actor, pathname));
  } catch (error) {
    return fail(error);
  }
}
