import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateDeploymentInput } from "@multivrs/client";
import { generateApiToken, hashApiToken, tokenHint } from "@/lib/api/api-token";
import {
  commitCheckoutArgs,
  deployArgsFor,
  shallowCloneArgs,
} from "@/lib/deployments/build-location";
import { prisma } from "@/lib/prisma";
import {
  assertReadableDirectory,
  resolveCliRunner,
  resolveWorkingDirectory,
  runCommand,
} from "@/lib/services/deployment-runner-command";
import { cliEnvironment } from "@/lib/services/deployment-runner-env";
import {
  appendRunnerLog,
  createRunnerLogStream,
} from "@/lib/services/deployment-runner-log.service";
import { deploymentEnvironment } from "@/lib/services/environment-variable.service";
import {
  issueProjectOidcToken,
  oidcConfigured,
} from "@/lib/services/oidc.service";
import { projectAccessWhere } from "@/lib/services/project-access";

interface BackgroundDeploymentOptions {
  apiUrl: string;
  input: CreateDeploymentInput;
}
export async function runBackgroundDeployment(
  userId: string,
  projectId: string,
  deploymentId: string,
  options: BackgroundDeploymentOptions,
) {
  await executeDeployment(userId, projectId, deploymentId, options);
}
async function executeDeployment(
  userId: string,
  projectId: string,
  deploymentId: string,
  { apiUrl, input }: BackgroundDeploymentOptions,
) {
  const tempDirectory = await mkdtemp(join(tmpdir(), "multivrs-runner-"));
  const checkoutDirectory = join(tempDirectory, "project");
  let temporaryTokenId: string | undefined;

  try {
    if (!input.repoUrl) {
      throw new Error("A repository URL is required for a remote build.");
    }

    // The route already checked the deploy permission; this only reads the project.
    const project = await prisma.project.findFirst({
      where: { id: projectId, OR: projectAccessWhere(userId) },
      select: { framework: true },
    });
    if (!project) {
      throw new Error("Project not found for deployment.");
    }
    const projectEnvironment = await deploymentEnvironment(
      projectId,
      input.target,
    );
    const oidc = oidcConfigured()
      ? await issueProjectOidcToken(userId, projectId, "multivrs-build")
      : undefined;

    const rawToken = generateApiToken();
    const tokenRecord = await prisma.apiToken.create({
      data: {
        userId,
        name: `Build token for ${deploymentId}`,
        tokenHash: hashApiToken(rawToken),
        tokenHint: tokenHint(rawToken),
        expiresAt: new Date(Date.now() + 60 * 60 * 1_000),
      },
      select: { id: true },
    });
    temporaryTokenId = tokenRecord.id;

    await appendRunnerLog(deploymentId, "Cloning repository");
    await runCommand(
      "git",
      shallowCloneArgs(input.repoUrl, input.branch),
      tempDirectory,
    );
    if (input.commitSha) {
      await appendRunnerLog(
        deploymentId,
        `Checking out commit ${input.commitSha.slice(0, 7)}`,
      );
      for (const args of commitCheckoutArgs(input.commitSha)) {
        await runCommand("git", args, checkoutDirectory);
      }
    }

    const workingDirectory = resolveWorkingDirectory(
      checkoutDirectory,
      input.rootDirectory,
    );
    await assertReadableDirectory(workingDirectory);

    await mkdir(join(workingDirectory, ".multivrs"), { recursive: true });
    await writeFile(
      join(workingDirectory, ".multivrs", "project.json"),
      JSON.stringify({ project_id: projectId }),
    );

    const runner = await resolveCliRunner();
    await appendRunnerLog(
      deploymentId,
      `Starting ${project.framework ?? "auto-detected"} ${input.target} build`,
    );

    const stream = createRunnerLogStream(deploymentId);
    await runCommand(
      runner.command,
      deployArgsFor(runner.args, input.target),
      workingDirectory,
      cliEnvironment({
        apiUrl,
        deploymentId,
        framework: project.framework,
        input,
        oidcToken: oidc?.token,
        projectEnvironment,
        runnerEnv: runner.env,
        token: rawToken,
      }),
      stream.write,
    ).finally(stream.close);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown deployment error";
    try {
      await prisma.deployment.update({
        where: { id: deploymentId },
        data: {
          status: "error",
          errorMessage: message,
          finishedAt: new Date(),
        },
      });
      await prisma.deploymentLog.create({
        data: {
          deploymentId,
          level: "error",
          message: message.slice(0, 20_000),
        },
      });
    } catch {}
  } finally {
    if (temporaryTokenId) {
      await prisma.apiToken
        .delete({ where: { id: temporaryTokenId } })
        .catch(() => undefined);
    }
    await rm(tempDirectory, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}
