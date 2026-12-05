import "server-only";
import type { CreateDeploymentInput, Deployment } from "@multivrs/client";
import { ConflictError } from "@multivrs/error-utils";
import { after } from "next/server";
import { buildMachineCanReach } from "@/lib/deployments/build-location";
import { withProjectBuildSettings } from "@/lib/deployments/build-settings";
import { prisma } from "@/lib/prisma";
import { runBackgroundDeployment } from "@/lib/services/build-runner";
import {
  cloudBuildConfigured,
  dispatchCloudBuild,
} from "@/lib/services/cloud-build-dispatch.service";
import {
  createDeployment,
  getDeployment,
} from "@/lib/services/deployment.service";
import { getProject } from "@/lib/services/project.service";

/**
 * Create a deployment and, when it builds from a repository, hand it to the
 * build service (or the local runner in development).
 */
export async function startDeployment(
  userId: string,
  projectId: string,
  requested: CreateDeploymentInput,
  apiUrl: string,
): Promise<Deployment> {
  const input = requested.repoUrl
    ? withProjectBuildSettings(
        requested,
        await getProject(userId, projectId, "deploy"),
      )
    : requested;
  const deployment = await createDeployment(userId, projectId, input);
  if (!input.repoUrl) return deployment;
  // The build machine calls the dashboard back, so it can't build for one
  // running on this computer; the local runner does instead.
  if (cloudBuildConfigured() && buildMachineCanReach(apiUrl)) {
    await dispatchCloudBuild({
      apiUrl,
      deploymentId: deployment.id,
      input,
      projectId,
      userId,
    });
  } else if (process.env.NODE_ENV !== "production") {
    after(() =>
      runBackgroundDeployment(userId, projectId, deployment.id, {
        apiUrl,
        input,
      }),
    );
  } else {
    const message = "Builds aren't set up in this environment yet.";
    await Promise.all([
      prisma.deployment.update({
        where: { id: deployment.id },
        data: {
          status: "error",
          errorMessage: message,
          finishedAt: new Date(),
        },
      }),
      prisma.deploymentLog.create({
        data: { deploymentId: deployment.id, level: "error", message },
      }),
    ]);
    throw new Error(message);
  }
  return deployment;
}

/**
 * Build a deployment's branch again, to the same target, from the project's
 * repository, with the project's stored build settings.
 */
export async function redeploy(
  userId: string,
  projectId: string,
  deploymentId: string,
  apiUrl: string,
): Promise<Deployment> {
  const [source, project] = await Promise.all([
    getDeployment(userId, projectId, deploymentId),
    getProject(userId, projectId, "deploy"),
  ]);
  if (!project.repositoryUrl) {
    throw new ConflictError(
      "This project isn't connected to a repository, so there's nothing to rebuild from.",
    );
  }
  return startDeployment(
    userId,
    projectId,
    {
      branch: source.branch ?? undefined,
      target: source.target,
      repoUrl: project.repositoryUrl,
    },
    apiUrl,
  );
}
