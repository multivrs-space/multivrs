import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  deleteFilesSchema,
  listFilesSchema,
  prepareUploadSchema,
} from "@/lib/schemas/storage.schemas";
import {
  deleteFiles,
  listFiles,
  prepareUpload,
  projectActor,
} from "@/lib/services/file-storage.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

async function actor(params: RouteParams["params"], action: "read" | "update") {
  return projectActor(await requireUserId(), (await params).id, action);
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const query = listFilesSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await listFiles(await actor(params, "read"), query));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const input = await parseBody(request, prepareUploadSchema);
    return ok(await prepareUpload(await actor(params, "update"), input), 201);
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { pathnames } = await parseBody(request, deleteFilesSchema);
    const who = await actor(params, "update");
    return ok({ deleted: await deleteFiles(who, pathnames) });
  } catch (error) {
    return fail(error);
  }
}
