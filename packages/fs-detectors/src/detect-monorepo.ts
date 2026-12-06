/**
 * Detect whether a repository is a monorepo, with which tool, and which
 * folders hold its workspace packages. Reads only root files, so it works over
 * any DetectorFilesystem; listing the folders is left to the caller.
 */
import type { MonorepoTool } from "@multivrs/config";
import type { DetectorFilesystem } from "./filesystem";

/** Where tools look when the repository names no workspace folders itself. */
const DEFAULT_PATTERNS = ["apps/*", "packages/*"];

async function readJson(fs: DetectorFilesystem, path: string): Promise<unknown> {
  if (!(await fs.exists(path))) return null;
  try {
    return JSON.parse(await fs.readFile(path));
  } catch {
    return null;
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/** The `packages:` list of a pnpm-workspace.yaml; enough YAML for that one key. */
function pnpmPatterns(yaml: string): string[] {
  const patterns: string[] = [];
  let inPackages = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const item = /^\s+-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(line);
    if (item?.[1]) patterns.push(item[1]);
    else if (/^\S/.test(line)) break;
  }
  return patterns;
}

/** Workspace folder patterns from package.json or pnpm-workspace.yaml. */
export async function workspacePatterns(fs: DetectorFilesystem): Promise<string[]> {
  const pkg = await readJson(fs, "package.json");
  if (pkg && typeof pkg === "object" && "workspaces" in pkg) {
    const { workspaces } = pkg;
    const listed =
      workspaces && typeof workspaces === "object" && "packages" in workspaces
        ? strings(workspaces.packages)
        : strings(workspaces);
    if (listed.length) return listed;
  }
  if (await fs.exists("pnpm-workspace.yaml")) {
    try {
      const listed = pnpmPatterns(await fs.readFile("pnpm-workspace.yaml"));
      if (listed.length) return listed;
    } catch {
      // An unreadable file reads as no workspaces.
    }
  }
  const lerna = await readJson(fs, "lerna.json");
  return lerna && typeof lerna === "object" && "packages" in lerna ? strings(lerna.packages) : [];
}

export interface MonorepoLayout {
  tool: MonorepoTool;
  /** Glob patterns for the workspace folders, `!` patterns excluding. */
  patterns: string[];
}

/** The repository's monorepo tool and workspace patterns, or `null` for a single project. */
export async function detectMonorepo(fs: DetectorFilesystem): Promise<MonorepoLayout | null> {
  const [turbo, nx, lerna, patterns] = await Promise.all([
    fs.exists("turbo.json"),
    fs.exists("nx.json"),
    fs.exists("lerna.json"),
    workspacePatterns(fs),
  ]);
  const tool: MonorepoTool | null = turbo
    ? "turborepo"
    : nx
      ? "nx"
      : lerna
        ? "lerna"
        : patterns.length
          ? "workspaces"
          : null;
  if (!tool) return null;
  return { tool, patterns: patterns.length ? patterns : DEFAULT_PATTERNS };
}

function segmentMatches(pattern: string, segment: string): boolean {
  if (pattern === "*") return true;
  const expression = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
  return new RegExp(`^${expression}$`).test(segment);
}

function globMatches(pattern: string[], path: string[]): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return path.length === 0;
  if (head === "**") {
    return path.some((_, index) => globMatches(rest, path.slice(index))) || globMatches(rest, []);
  }
  const [first, ...remaining] = path;
  return first !== undefined && segmentMatches(head, first) && globMatches(rest, remaining);
}

function split(path: string): string[] {
  return path.split("/").filter((segment) => segment && segment !== ".");
}

/** Whether `folder` is a workspace package under these patterns (later `!` patterns exclude). */
export function isWorkspaceFolder(folder: string, patterns: string[]): boolean {
  const path = split(folder);
  let included = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    const glob = split(negated ? pattern.slice(1) : pattern);
    if (globMatches(glob, path)) included = !negated;
  }
  return included;
}
