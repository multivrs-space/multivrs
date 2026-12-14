/**
 * Auto deploy: a webhook on the project's GitHub repository tells Multivrs
 * about every push and pull request. Shared by the server and the dashboard.
 */

/** The GitHub permission Multivrs asks for to add and remove that webhook. */
export const GITHUB_HOOK_SCOPE = "admin:repo_hook";

export type AutoDeployStatus =
  /** The webhook is on the repository: pushes deploy. */
  | "on"
  /** Nothing is set up yet, and Multivrs can turn it on. */
  | "off"
  /** GitHub isn't connected, or the connection can't manage webhooks. */
  | "needs_access"
  /** The connected GitHub account isn't an admin of the repository. */
  | "not_admin"
  /** The project isn't linked to a GitHub repository. */
  | "no_repository"
  /** This server can't receive GitHub events. */
  | "unavailable";

export interface AutoDeployState {
  status: AutoDeployStatus;
  /** owner/name, when the project is linked to a GitHub repository. */
  repository: string | null;
}

const GITHUB_REPOSITORY =
  /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

/** owner/name from a GitHub repository URL, or null for anything else. */
export function githubRepositoryName(url: string | null | undefined) {
  const match = url?.trim().match(GITHUB_REPOSITORY);
  return match ? `${match[1]}/${match[2]}` : null;
}
