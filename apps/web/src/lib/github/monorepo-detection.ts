import "server-only";
import type { FrameworkId, MonorepoTool } from "@multivrs/config";
import {
  detectFrameworkId,
  detectMonorepo,
  isWorkspaceFolder,
} from "@multivrs/fs-detectors";
import {
  type GitHubFilesystem,
  GitHubTreeFilesystem,
} from "@/lib/github/github-filesystem";
import { repositoryFiles } from "@/lib/github/github-tree";

/** Each app costs one read (its package.json); a list needn't show more. */
const MAX_FOLDERS = 12;
/** Files that make a workspace folder a project of its own. */
const PROJECT_FILES = new Set([
  "Gemfile",
  "go.mod",
  "package.json",
  "pyproject.toml",
  "requirements.txt",
]);

export interface MonorepoDetection {
  tool: MonorepoTool;
  /** Workspace folders with a framework Multivrs can build, by path. */
  apps: { path: string; framework: FrameworkId }[];
}

/**
 * Whether a repository is a monorepo and which of its workspace folders are
 * deployable apps. `root` reads the repository's top level.
 */
export async function detectRepositoryMonorepo(
  location: { owner: string; repo: string; ref: string },
  token: string | null,
  root: GitHubFilesystem,
): Promise<MonorepoDetection | null> {
  const layout = await detectMonorepo(root);
  if (!layout) return null;
  const paths = await repositoryFiles(location, token);
  if (!paths) return { tool: layout.tool, apps: [] };
  const folders = new Set<string>();
  for (const path of paths) {
    const slash = path.lastIndexOf("/");
    if (slash < 0 || !PROJECT_FILES.has(path.slice(slash + 1))) continue;
    const folder = path.slice(0, slash);
    if (isWorkspaceFolder(folder, layout.patterns)) folders.add(folder);
  }
  const candidates = [...folders].sort().slice(0, MAX_FOLDERS);
  const detected = await Promise.all(
    candidates.map(async (path) => {
      const framework = await detectFrameworkId(
        new GitHubTreeFilesystem(paths, path, root),
      ).catch(() => null);
      return framework ? { path, framework } : null;
    }),
  );
  return {
    tool: layout.tool,
    apps: detected.filter((app) => app !== null),
  };
}
