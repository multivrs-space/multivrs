import "server-only";
import { ConflictError } from "@multivrs/error-utils";
import type { Prisma } from "@prisma/client";
import {
  type AutoDeployState,
  type AutoDeployStatus,
  githubRepositoryName,
} from "@/lib/github/auto-deploy";
import { githubAccessToken, githubFetch } from "@/lib/github/github-client";
import { prisma } from "@/lib/prisma";
import { SITE_URL } from "@/lib/site";

/** Where GitHub sends pushes and pull requests for every linked repository. */
const HOOK_URL = `${SITE_URL}/api/github/webhooks/deployments`;
const HOOK_EVENTS = ["push", "pull_request"];
/** Token scopes that can manage repository webhooks. */
const HOOK_SCOPES = ["admin:repo_hook", "write:repo_hook", "repo"];

type Hook = { id: number; active: boolean; config?: { url?: string } };
type Refusal = Extract<AutoDeployStatus, "needs_access" | "not_admin">;
type HookLookup = { status: "found"; hook: Hook | null } | { status: Refusal };

/**
 * Projects linked to a repository, however its URL was written: GitHub sends
 * `owner/name` with its own capitalisation, people paste it with `.git`, a
 * trailing slash or `www.`.
 */
export function repositoryProjectsWhere(
  fullName: string,
): Prisma.ProjectWhereInput {
  const urls = [
    `https://github.com/${fullName}`,
    `https://github.com/${fullName}.git`,
    `https://github.com/${fullName}/`,
    `https://www.github.com/${fullName}`,
    `http://github.com/${fullName}`,
  ];
  return {
    OR: urls.map((url) => ({
      repositoryUrl: { equals: url, mode: "insensitive" as const },
    })),
  };
}

/** Whether pushes to the project's repository deploy, as the signed-in user sees it. */
export async function readAutoDeploy(
  repositoryUrl: string | null,
  headers: Headers,
): Promise<AutoDeployState> {
  const setup = await prepare(repositoryUrl, headers);
  if ("status" in setup) return setup;
  const found = await findHook(setup.repository, setup.token);
  if (found.status !== "found")
    return { repository: setup.repository, status: found.status };
  return {
    repository: setup.repository,
    status: found.hook?.active ? "on" : "off",
  };
}

/** Add the Multivrs webhook to the project's repository, or switch it back on. */
export async function enableAutoDeploy(
  repositoryUrl: string | null,
  headers: Headers,
): Promise<AutoDeployState> {
  const setup = await prepare(repositoryUrl, headers);
  if ("status" in setup) return setup;
  const { repository, token } = setup;
  const found = await findHook(repository, token);
  if (found.status !== "found") return { repository, status: found.status };
  const secret = process.env.GITHUB_WEBHOOK_SECRET as string;
  const config = {
    content_type: "json",
    insecure_ssl: "0",
    secret,
    url: HOOK_URL,
  };
  const response = found.hook
    ? await githubFetch(`/repos/${repository}/hooks/${found.hook.id}`, token, {
        body: { active: true, config, events: HOOK_EVENTS },
        method: "PATCH",
      })
    : await githubFetch(`/repos/${repository}/hooks`, token, {
        body: { active: true, config, events: HOOK_EVENTS, name: "web" },
        method: "POST",
      });
  if (response.ok) return { repository, status: "on" };
  const refused = accessStatus(response);
  if (refused) return { repository, status: refused };
  throw new ConflictError(
    `GitHub didn't add the webhook to ${repository} (${response.status}). Try again in a moment.`,
  );
}

/**
 * Take the Multivrs webhook off a repository once no project is linked to it
 * any more. Best effort: a webhook left behind only sends events that match
 * no project.
 */
export async function removeUnusedAutoDeploy(
  repositoryUrl: string | null,
  headers: Headers,
): Promise<void> {
  const repository = githubRepositoryName(repositoryUrl);
  if (!repository) return;
  const stillLinked = await prisma.project.count({
    where: repositoryProjectsWhere(repository),
  });
  if (stillLinked > 0) return;
  const token = await githubAccessToken(headers);
  if (!token) return;
  const found = await findHook(repository, token);
  if (found.status !== "found" || !found.hook) return;
  await githubFetch(`/repos/${repository}/hooks/${found.hook.id}`, token, {
    method: "DELETE",
  });
}

async function prepare(
  repositoryUrl: string | null,
  headers: Headers,
): Promise<AutoDeployState | { repository: string; token: string }> {
  const repository = githubRepositoryName(repositoryUrl);
  if (!repository) return { repository: null, status: "no_repository" };
  // GitHub can only deliver to a public HTTPS address, signed with our secret.
  if (!process.env.GITHUB_WEBHOOK_SECRET || !HOOK_URL.startsWith("https://"))
    return { repository, status: "unavailable" };
  const token = await githubAccessToken(headers);
  if (!token) return { repository, status: "needs_access" };
  return { repository, token };
}

async function findHook(
  repository: string,
  token: string,
): Promise<HookLookup> {
  const response = await githubFetch(
    `/repos/${repository}/hooks?per_page=100`,
    token,
  );
  if (!response.ok) {
    const refused = accessStatus(response);
    if (refused) return { status: refused };
    throw new ConflictError(
      `GitHub didn't list the webhooks on ${repository} (${response.status}). Try again in a moment.`,
    );
  }
  const hooks = (await response.json()) as Hook[];
  return {
    hook: hooks.find((hook) => hook.config?.url === HOOK_URL) ?? null,
    status: "found",
  };
}

/**
 * GitHub answers 403 or 404 both when the token lacks the webhook scope and
 * when the account isn't an admin of the repository; the token's scopes tell
 * them apart.
 */
function accessStatus(response: Response): Refusal | null {
  if (response.status === 401) return "needs_access";
  if (response.status !== 403 && response.status !== 404) return null;
  const scopes = (response.headers.get("x-oauth-scopes") ?? "")
    .split(",")
    .map((scope) => scope.trim());
  return HOOK_SCOPES.some((scope) => scopes.includes(scope))
    ? "not_admin"
    : "needs_access";
}
