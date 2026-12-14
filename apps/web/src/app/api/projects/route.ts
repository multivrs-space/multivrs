/**
 * Control-plane API: /api/projects
 *   GET  → list the authenticated user's projects
 *   POST → create a project
 */
import { createProjectInputSchema } from "@multivrs/client";
import { after, type NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { logWarning } from "@/lib/services/logger.service";
import { createProject, listProjects } from "@/lib/services/project.service";
import { enableAutoDeploy } from "@/lib/services/repository-webhook.service";

export async function GET() {
  try {
    const userId = await requireUserId();
    return ok(await listProjects(userId));
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const userId = await requireUserId();
    const input = await parseBody(req, createProjectInputSchema);
    const project = await createProject(userId, input);
    // A project imported from GitHub deploys on every push from the start.
    if (project.repositoryUrl) {
      const headers = new Headers(req.headers);
      after(() =>
        enableAutoDeploy(project.repositoryUrl, headers).catch((error) =>
          logWarning("auto_deploy.webhook_not_added", error),
        ),
      );
    }
    return ok(project, 201);
  } catch (err) {
    return fail(err);
  }
}
