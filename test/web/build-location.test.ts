/**
 * web — where a repository build runs: the cloud build machine only when it
 * can call the dashboard back, and the local runner's clone and target.
 */
import { describe, expect, test } from "bun:test";
import {
  buildMachineCanReach,
  commitCheckoutArgs,
  deployArgsFor,
  shallowCloneArgs,
} from "../../apps/web/src/lib/deployments/build-location";

describe("buildMachineCanReach", () => {
  test.each([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
    "http://app.localhost:3000",
    "not a url",
  ])("not %p", (url) => {
    expect(buildMachineCanReach(url)).toBe(false);
  });

  test("a public dashboard", () => {
    expect(buildMachineCanReach("https://multivrs.space")).toBe(true);
  });
});

describe("shallowCloneArgs", () => {
  test("clones the chosen branch", () => {
    expect(shallowCloneArgs("https://github.com/acme/site", "fix/nav")).toEqual([
      "clone",
      "--depth",
      "1",
      "--branch",
      "fix/nav",
      "https://github.com/acme/site",
      "project",
    ]);
  });

  test("the default branch when none is named", () => {
    expect(shallowCloneArgs("https://github.com/acme/site")).toEqual([
      "clone",
      "--depth",
      "1",
      "https://github.com/acme/site",
      "project",
    ]);
  });
});

describe("deployArgsFor", () => {
  const args = ["run", "--", "deploy", "--prod"];

  test("production keeps --prod", () => {
    expect(deployArgsFor(args, "production")).toEqual(args);
  });

  test("a preview drops it", () => {
    expect(deployArgsFor(args, "preview")).toEqual(["run", "--", "deploy"]);
  });
});

describe("commitCheckoutArgs", () => {
  const sha = "147B618CDD991C1D2B26778F0B91F18116E2BEB6";

  test("fetches the commit on its own, then checks it out", () => {
    expect(commitCheckoutArgs(sha)).toEqual([
      ["fetch", "--quiet", "--depth", "1", "origin", sha.toLowerCase()],
      ["checkout", "--quiet", "--detach", "FETCH_HEAD"],
    ]);
  });

  test("refuses anything but a full SHA", () => {
    expect(() => commitCheckoutArgs("147b618")).toThrow();
    expect(() => commitCheckoutArgs("--upload-pack=evil")).toThrow();
  });
});
