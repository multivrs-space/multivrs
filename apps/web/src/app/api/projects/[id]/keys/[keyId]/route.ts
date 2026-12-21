import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { deleteProjectKey } from "@/lib/services/project-key.service";

interface RouteParams {
  params: Promise<{ id: string; keyId: string }>;
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const { id, keyId } = await params;
    await deleteProjectKey(await requireUserId(), id, keyId);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
