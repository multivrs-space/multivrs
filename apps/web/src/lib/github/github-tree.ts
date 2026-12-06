import "server-only";
import { z } from "zod";
import { githubFetch } from "@/lib/github/github-client";

const treeSchema = z.object({
  tree: z.array(z.object({ path: z.string(), type: z.string() })),
});

/**
 * Every file path in a repository at `ref`, from one request. GitHub cuts the
 * list short for very large repositories; detection then works from what came.
 */
export async function repositoryFiles(
  location: { owner: string; repo: string; ref: string },
  token: string | null,
): Promise<Set<string> | null> {
  const { owner, repo, ref } = location;
  const response = await githubFetch(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    token,
  );
  if (!response.ok) return null;
  const { tree } = treeSchema.parse(await response.json());
  return new Set(
    tree.filter((entry) => entry.type === "blob").map((entry) => entry.path),
  );
}
