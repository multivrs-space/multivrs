/**
 * Control-plane API: /api/projects/[id]/auto-deploy
 *   GET  → whether pushes to the project's GitHub repository deploy
 *   POST → add the Multivrs webhook to that repository
 */
import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { getProject } from "@/lib/services/project.service";
import {
  enableAutoDeploy,
  readAutoDeploy,
} from "@/lib/services/repository-webhook.service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const { id } = await params;
    const project = await getProject(userId, id);
    return ok(await readAutoDeploy(project.repositoryUrl, request.headers));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const { id } = await params;
    const project = await getProject(userId, id, "update");
    return ok(await enableAutoDeploy(project.repositoryUrl, request.headers));
  } catch (error) {
    return fail(error);
  }
}
