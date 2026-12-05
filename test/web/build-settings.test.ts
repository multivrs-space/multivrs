/**
 * web — a project's stored build settings: what gets stored from a form, and
 * how a repository build falls back to them (redeploys name none).
 */
import { describe, expect, test } from "bun:test";
import {
  storedBuildSettings,
  withProjectBuildSettings,
} from "../../apps/web/src/lib/deployments/build-settings";

const marketing = {
  rootDirectory: "apps/marketing",
  installCommand: null,
  buildCommand: null,
  outputDirectory: null,
};

describe("storedBuildSettings", () => {
  test("keeps only the keys given", () => {
    expect(storedBuildSettings({ rootDirectory: "apps/web" })).toEqual({
      rootDirectory: "apps/web",
    });
  });

  test("blank values and the repository root go back to detected", () => {
    expect(
      storedBuildSettings({
        rootDirectory: ".",
        installCommand: "   ",
        buildCommand: null,
        outputDirectory: "./",
      }),
    ).toEqual({
      rootDirectory: null,
      installCommand: null,
      buildCommand: null,
      outputDirectory: null,
    });
  });

  test("folders lose a leading ./ and trailing slashes", () => {
    expect(
      storedBuildSettings({
        rootDirectory: "./apps/marketing/",
        outputDirectory: "dist/",
      }),
    ).toEqual({ rootDirectory: "apps/marketing", outputDirectory: "dist" });
  });

  test("commands are trimmed, not rewritten", () => {
    expect(storedBuildSettings({ installCommand: "  cd ../.. && bun install  " })).toEqual({
      installCommand: "cd ../.. && bun install",
    });
  });
});

describe("withProjectBuildSettings", () => {
  const redeploy = {
    branch: "main",
    target: "production" as const,
    repoUrl: "https://github.com/acme/site",
  };

  test("a redeploy builds the project's folder", () => {
    expect(withProjectBuildSettings(redeploy, marketing)).toEqual({
      ...redeploy,
      rootDirectory: "apps/marketing",
    });
  });

  test("settings the deploy names win", () => {
    const input = { ...redeploy, rootDirectory: "apps/web", buildCommand: "make" };
    expect(
      withProjectBuildSettings(input, { ...marketing, buildCommand: "bun run build" }),
    ).toEqual(input);
  });

  test("a project with nothing stored leaves the input as it is", () => {
    const none = {
      rootDirectory: null,
      installCommand: null,
      buildCommand: null,
      outputDirectory: null,
    };
    expect(withProjectBuildSettings(redeploy, none)).toEqual(redeploy);
  });
});
