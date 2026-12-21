import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import {
  deleteFilesSchema,
  listFilesSchema,
  prepareUploadSchema,
} from "@/lib/schemas/storage.schemas";
import {
  deleteFiles,
  listFiles,
  prepareUpload,
} from "@/lib/services/file-storage.service";
import { projectFromKey } from "@/lib/services/project-key.service";

/** A project's files, for its own server code. */
export async function GET(request: NextRequest) {
  try {
    const actor = await projectFromKey(request);
    const query = listFilesSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await listFiles(actor, query));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await projectFromKey(request);
    const input = await parseBody(request, prepareUploadSchema);
    return ok(await prepareUpload(actor, input), 201);
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const actor = await projectFromKey(request);
    const { pathnames } = await parseBody(request, deleteFilesSchema);
    return ok({ deleted: await deleteFiles(actor, pathnames) });
  } catch (error) {
    return fail(error);
  }
}
