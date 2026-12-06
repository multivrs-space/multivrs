import { describe, expect, test } from "bun:test";
import {
  type DetectorFilesystem,
  detectMonorepo,
  isWorkspaceFolder,
  workspacePatterns,
} from "@multivrs/fs-detectors";

function memoryFs(files: Record<string, string>): DetectorFilesystem {
  return {
    exists: async (path) => path in files,
    readFile: async (path) => {
      const content = files[path];
      if (content === undefined) throw new Error(`missing ${path}`);
      return content;
    },
  };
}

describe("monorepo detection", () => {
  test("a Turborepo with package.json workspaces", async () => {
    const fs = memoryFs({
      "package.json": JSON.stringify({ workspaces: ["apps/*", "packages/*", "!apps/video"] }),
      "turbo.json": "{}",
    });
    expect(await detectMonorepo(fs)).toEqual({
      tool: "turborepo",
      patterns: ["apps/*", "packages/*", "!apps/video"],
    });
  });

  test("workspaces alone, in the object form", async () => {
    const fs = memoryFs({
      "package.json": JSON.stringify({ workspaces: { packages: ["sites/*"] } }),
    });
    expect(await detectMonorepo(fs)).toEqual({ tool: "workspaces", patterns: ["sites/*"] });
  });

  test("pnpm-workspace.yaml packages", async () => {
    const fs = memoryFs({
      "package.json": "{}",
      "pnpm-workspace.yaml":
        "packages:\n  - 'apps/*'\n  - \"tools/**\" # scripts\nonlyBuiltDependencies:\n  - esbuild\n",
    });
    expect(await workspacePatterns(fs)).toEqual(["apps/*", "tools/**"]);
  });

  test("Nx with no workspace list uses the usual folders", async () => {
    const fs = memoryFs({ "package.json": "{}", "nx.json": "{}" });
    expect(await detectMonorepo(fs)).toEqual({ tool: "nx", patterns: ["apps/*", "packages/*"] });
  });

  test("a single project is not a monorepo", async () => {
    const fs = memoryFs({ "package.json": JSON.stringify({ dependencies: { next: "16" } }) });
    expect(await detectMonorepo(fs)).toBeNull();
  });

  test("matches workspace folders, honouring exclusions", () => {
    const patterns = ["apps/*", "packages/*/*", "!apps/video"];
    expect(isWorkspaceFolder("apps/web", patterns)).toBe(true);
    expect(isWorkspaceFolder("apps/video", patterns)).toBe(false);
    expect(isWorkspaceFolder("packages/ui", patterns)).toBe(false);
    expect(isWorkspaceFolder("packages/configs/biome", patterns)).toBe(true);
    expect(isWorkspaceFolder("apps/web/src", patterns)).toBe(false);
    expect(isWorkspaceFolder("tools/a/b", ["tools/**"])).toBe(true);
  });
});
