import "server-only";
import type { DetectorFilesystem } from "@multivrs/fs-detectors";
import { z } from "zod";
import { githubFetch } from "@/lib/github/github-client";

const directoryEntrySchema = z.object({ name: z.string(), type: z.string() });
const fileSchema = z.object({ content: z.string(), encoding: z.string() });

interface RepositoryLocation {
  owner: string;
  repo: string;
  ref: string;
  /** Directory inside the repository, without leading or trailing slashes. */
  root: string;
}

/**
 * Detector filesystem over the GitHub contents API. Every framework signal is a
 * root-level file, so one directory listing answers `exists` and only the files
 * detectors actually read (package.json) cost a second request.
 */
export class GitHubFilesystem implements DetectorFilesystem {
  private listing: Promise<Set<string>> | null = null;
  /** Several detectors read package.json; each file costs one request. */
  private readonly reads = new Map<string, Promise<string>>();

  constructor(
    private readonly location: RepositoryLocation,
    private readonly token: string | null,
  ) {}

  private contentsPath(path: string) {
    const { owner, repo, ref, root } = this.location;
    const full = [root, path].filter(Boolean).join("/");
    const encoded = full.split("/").map(encodeURIComponent).join("/");
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}?ref=${encodeURIComponent(ref)}`;
  }

  private names(): Promise<Set<string>> {
    this.listing ??= githubFetch(this.contentsPath(""), this.token).then(
      async (response) => {
        if (!response.ok) {
          throw new Error(
            `GitHub returned ${response.status} listing the repository`,
          );
        }
        const entries = directoryEntrySchema
          .array()
          .parse(await response.json());
        return new Set(entries.map((entry) => entry.name));
      },
    );
    return this.listing;
  }

  async exists(path: string): Promise<boolean> {
    if (path.includes("/")) return false;
    return (await this.names()).has(path);
  }

  readFile(path: string): Promise<string> {
    let read = this.reads.get(path);
    if (!read) {
      read = this.fetchFile(path);
      this.reads.set(path, read);
    }
    return read;
  }

  private async fetchFile(path: string): Promise<string> {
    const response = await githubFetch(this.contentsPath(path), this.token);
    if (!response.ok) throw new Error(`Could not read ${path}`);
    const file = fileSchema.parse(await response.json());
    if (file.encoding !== "base64")
      throw new Error(`Unexpected encoding for ${path}`);
    return Buffer.from(file.content, "base64").toString("utf8");
  }
}

/**
 * One folder of a repository whose file list is already known (see
 * github-tree.ts): `exists` costs nothing, and reads go through `reader`.
 */
export class GitHubTreeFilesystem implements DetectorFilesystem {
  constructor(
    private readonly paths: ReadonlySet<string>,
    private readonly folder: string,
    private readonly reader: GitHubFilesystem,
  ) {}

  async exists(path: string): Promise<boolean> {
    return this.paths.has(`${this.folder}/${path}`);
  }

  readFile(path: string): Promise<string> {
    return this.reader.readFile(`${this.folder}/${path}`);
  }
}
