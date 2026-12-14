/**
 * Control-plane API: /api/projects/[id]
 *   GET → fetch a single project the user owns
 */
import { updateProjectInputSchema } from "@multivrs/client";
import { after, type NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { logWarning } from "@/lib/services/logger.service";
import {
  deleteProject,
  getProject,
  updateProject,
} from "@/lib/services/project.service";
import {
  enableAutoDeploy,
  removeUnusedAutoDeploy,
} from "@/lib/services/repository-webhook.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const { id } = await params;
    return ok(await getProject(userId, id));
  } catch (err) {
    return fail(err);
  }
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const { id } = await params;
    const input = await parseBody(request, updateProjectInputSchema);
    const before =
      input.repositoryUrl === undefined
        ? null
        : await getProject(userId, id, "update");
    const project = await updateProject(userId, id, input);
    // Linking another repository moves auto deploy with it.
    if (before && before.repositoryUrl !== project.repositoryUrl) {
      const headers = new Headers(request.headers);
      after(async () => {
        await removeUnusedAutoDeploy(before.repositoryUrl, headers).catch(
          (error) => logWarning("auto_deploy.webhook_not_removed", error),
        );
        if (project.repositoryUrl)
          await enableAutoDeploy(project.repositoryUrl, headers).catch(
            (error) => logWarning("auto_deploy.webhook_not_added", error),
          );
      });
    }
    return ok(project);
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const { id } = await params;
    await deleteProject(userId, id);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
