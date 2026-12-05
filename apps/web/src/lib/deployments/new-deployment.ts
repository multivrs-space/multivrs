/** What the Deployments page needs to start a build of any branch. */
export interface NewDeploymentOptions {
  projectId: string;
  repositoryUrl: string;
  /** The production branch: where production last deployed from, else main. */
  defaultBranch: string;
  /** Branches this project has deployed, newest first, the default first. */
  branches: string[];
}

export type DeploymentTargetChoice = "production" | "preview";

/**
 * Branches to suggest and the one to start from, from the project's
 * deployments (newest first).
 */
export function deploymentBranchChoices(
  deployments: { branch: string | null; target: string }[],
): Pick<NewDeploymentOptions, "defaultBranch" | "branches"> {
  const defaultBranch =
    deployments.find((deployment) => deployment.target === "production")
      ?.branch || "main";
  const branches = new Set([defaultBranch]);
  for (const { branch } of deployments) if (branch) branches.add(branch);
  return { defaultBranch, branches: [...branches] };
}

/** Production for the production branch; anything else previews first. */
export function suggestedTarget(
  branch: string,
  defaultBranch: string,
): DeploymentTargetChoice {
  return branch.trim() === defaultBranch ? "production" : "preview";
}

/**
 * A branch name as typed, trimmed, or null when git wouldn't accept it as
 * one (spaces, `..`, a leading `-`, and the like).
 */
export function cleanBranchName(value: string): string | null {
  const branch = value.trim();
  if (!branch || branch.length > 255) return null;
  if (/[\s~^:?*[\\]|\.\.|@\{|\/\/|\/\.|^[-/.]|[/.]$|\.lock$/.test(branch)) {
    return null;
  }
  return branch;
}

/** What to deploy: a branch's newest commit, or one exact commit. */
export type DeploymentRef =
  | { kind: "branch"; branch: string }
  | { kind: "commit"; commitSha: string }
  | { kind: "invalid"; message: string };

export const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

/** "colesites/kontinueai" from its GitHub address, lowercased; null otherwise. */
export function githubRepository(url: string): string | null {
  const match =
    /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)/i.exec(
      url.trim(),
    );
  const [, owner, name] = match ?? [];
  if (!owner || !name) return null;
  return `${owner}/${name.replace(/\.git$/i, "")}`.toLowerCase();
}

/**
 * Reads what was typed or pasted: a branch, a full commit SHA, or a GitHub
 * link to a branch (`/tree/…`) or commit (`/commit/…`) of `repositoryUrl`.
 * Null while empty.
 */
export function parseDeploymentRef(
  value: string,
  repositoryUrl: string,
): DeploymentRef | null {
  const text = value.trim();
  if (!text) return null;
  const link = /^(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(text)
    ? text.replace(/^(?!https?:\/\/)/i, "https://")
    : null;
  if (link) return linkRef(link, repositoryUrl);
  if (FULL_COMMIT_SHA.test(text.toLowerCase())) {
    return { kind: "commit", commitSha: text.toLowerCase() };
  }
  if (/^[0-9a-f]{7,39}$/i.test(text)) {
    return {
      kind: "invalid",
      message:
        "Use the full 40-character commit SHA, or paste the commit's link.",
    };
  }
  const branch = cleanBranchName(text);
  return branch
    ? { kind: "branch", branch }
    : { kind: "invalid", message: "That isn't a valid branch name." };
}

function linkRef(link: string, repositoryUrl: string): DeploymentRef {
  const linked = githubRepository(link);
  const own = githubRepository(repositoryUrl);
  if (!linked) {
    return {
      kind: "invalid",
      message: "Paste a link to a branch or a commit.",
    };
  }
  if (own && linked !== own) {
    return {
      kind: "invalid",
      message: `That link is to ${linked}; this project deploys ${own}.`,
    };
  }
  const path = new URL(link).pathname.split("/").filter(Boolean).slice(2);
  const [kind, ...rest] = path.map(decodeURIComponent);
  const first = rest[0]?.toLowerCase() ?? "";
  if (kind === "commit" && FULL_COMMIT_SHA.test(first)) {
    return { kind: "commit", commitSha: first };
  }
  if (kind === "tree" && rest.length) {
    const ref = rest.join("/");
    if (FULL_COMMIT_SHA.test(ref.toLowerCase())) {
      return { kind: "commit", commitSha: ref.toLowerCase() };
    }
    const branch = cleanBranchName(ref);
    if (branch) return { kind: "branch", branch };
  }
  if (kind === "pull") {
    return {
      kind: "invalid",
      message: "Paste the pull request's branch name or its commit link.",
    };
  }
  return { kind: "invalid", message: "Paste a link to a branch or a commit." };
}

/** The request body for a ref: the branch, or the commit to check out. */
export function deploymentRefBody(
  ref: Extract<DeploymentRef, { kind: "branch" | "commit" }>,
): { branch: string } | { commitSha: string } {
  return ref.kind === "branch"
    ? { branch: ref.branch }
    : { commitSha: ref.commitSha };
}
