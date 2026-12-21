import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { fileUrlSchema } from "@/lib/schemas/storage.schemas";
import { fileUrl } from "@/lib/services/file-storage.service";
import { projectFromKey } from "@/lib/services/project-key.service";

export async function POST(request: NextRequest) {
  try {
    const actor = await projectFromKey(request);
    const { expiresIn, pathname } = await parseBody(request, fileUrlSchema);
    return ok(await fileUrl(actor, pathname, expiresIn));
  } catch (error) {
    return fail(error);
  }
}
