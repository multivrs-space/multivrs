import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  updateAuthAppSchema,
} from "@/lib/schemas/auth-app.schemas";
import { deleteAuthApp, updateAuthApp } from "@/lib/services/auth-app.service";
import {
  connectProject,
  disconnectAuthApp,
} from "@/lib/services/project-connections.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

/** Rename it, or change its project and connect it there if asked. */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const input = await parseBody(request, updateAuthAppSchema);
    const { leftProjectId, productionId } = await updateAuthApp(
      userId,
      appId,
      input,
    );
    if (leftProjectId) {
      await disconnectAuthApp(userId, leftProjectId, productionId);
    }
    return ok({
      connections:
        input.connect && input.projectId
          ? await connectProject(userId, input.projectId, {
              authAppId: productionId,
            })
          : null,
    });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    await deleteAuthApp(userId, appId);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
