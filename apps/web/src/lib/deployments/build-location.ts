/**
 * Whether the cloud build machine can call the dashboard back at `apiUrl`.
 * It streams logs and uploads the build there, so a dashboard running on
 * this computer builds with the local runner instead.
 */
export function buildMachineCanReach(apiUrl: string): boolean {
  let host: string;
  try {
    host = new URL(apiUrl).hostname;
  } catch {
    return false;
  }
  return !(
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  );
}

/** A shallow clone of `branch` (the default branch when none is named). */
export function shallowCloneArgs(repoUrl: string, branch?: string): string[] {
  return [
    "clone",
    "--depth",
    "1",
    ...(branch ? ["--branch", branch] : []),
    repoUrl,
    "project",
  ];
}

/** The CLI's deploy arguments for a target: only production passes --prod. */
export function deployArgsFor(
  args: string[],
  target: "production" | "preview",
): string[] {
  return target === "production"
    ? args
    : args.filter((arg) => arg !== "--prod");
}

/**
 * Git steps that move a shallow clone to one exact commit, fetched on its
 * own. Throws unless `sha` is a full commit SHA.
 */
export function commitCheckoutArgs(sha: string): string[][] {
  const commit = sha.toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error("A commit needs its full 40-character SHA.");
  }
  return [
    ["fetch", "--quiet", "--depth", "1", "origin", commit],
    ["checkout", "--quiet", "--detach", "FETCH_HEAD"],
  ];
}
