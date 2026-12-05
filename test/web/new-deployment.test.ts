/**
 * web — starting a new deployment: which branch the dialog starts from,
 * where a branch deploys by default, and which branch names it accepts.
 */
import { describe, expect, test } from "bun:test";
import {
  cleanBranchName,
  deploymentBranchChoices,
  githubRepository,
  parseDeploymentRef,
  suggestedTarget,
} from "../../apps/web/src/lib/deployments/new-deployment";

describe("deploymentBranchChoices", () => {
  test("starts from the branch production last deployed", () => {
    expect(
      deploymentBranchChoices([
        { branch: "fix/nav", target: "preview" },
        { branch: "release", target: "production" },
        { branch: "main", target: "production" },
      ]),
    ).toEqual({ defaultBranch: "release", branches: ["release", "fix/nav", "main"] });
  });

  test("falls back to main with no production deployment", () => {
    expect(deploymentBranchChoices([{ branch: "fix/nav", target: "preview" }])).toEqual({
      defaultBranch: "main",
      branches: ["main", "fix/nav"],
    });
  });

  test("a project with no deployments offers main", () => {
    expect(deploymentBranchChoices([])).toEqual({
      defaultBranch: "main",
      branches: ["main"],
    });
  });

  test("skips deployments without a branch", () => {
    expect(
      deploymentBranchChoices([
        { branch: null, target: "production" },
        { branch: "main", target: "preview" },
      ]).branches,
    ).toEqual(["main"]);
  });
});

describe("suggestedTarget", () => {
  test("the production branch goes to production", () => {
    expect(suggestedTarget(" main ", "main")).toBe("production");
  });

  test("other branches preview", () => {
    expect(suggestedTarget("fix/nav", "main")).toBe("preview");
  });
});

describe("cleanBranchName", () => {
  test("accepts ordinary branch names, trimmed", () => {
    expect(cleanBranchName("  feat/new-deployment ")).toBe("feat/new-deployment");
    expect(cleanBranchName("release-1.2")).toBe("release-1.2");
  });

  test.each([
    "",
    "   ",
    "has space",
    "a..b",
    "-flag",
    "/lead",
    "trail/",
    "dot.",
    "x.lock",
    "a//b",
    "a/.hidden",
    "what?",
    "at@{1}",
  ])("rejects %p", (name) => {
    expect(cleanBranchName(name)).toBeNull();
  });
});

const REPO = "https://github.com/colesites/kontinueai";
const SHA = "147b618cdd991c1d2b26778f0b91f18116e2beb6";

describe("githubRepository", () => {
  test("owner/name from a repository or deeper link", () => {
    expect(githubRepository("https://github.com/ColeSites/KontinueAI.git")).toBe(
      "colesites/kontinueai",
    );
    expect(githubRepository(`${REPO}/commit/${SHA}`)).toBe("colesites/kontinueai");
  });

  test("null for anything else", () => {
    expect(githubRepository("https://gitlab.com/a/b")).toBeNull();
  });
});

describe("parseDeploymentRef", () => {
  test("empty is nothing yet", () => {
    expect(parseDeploymentRef("  ", REPO)).toBeNull();
  });

  test("a branch name", () => {
    expect(parseDeploymentRef(" feat/nav ", REPO)).toEqual({
      kind: "branch",
      branch: "feat/nav",
    });
  });

  test("a full commit SHA, in any case", () => {
    expect(parseDeploymentRef(SHA.toUpperCase(), REPO)).toEqual({
      kind: "commit",
      commitSha: SHA,
    });
  });

  test("a short SHA asks for the full one", () => {
    expect(parseDeploymentRef("147b618", REPO)?.kind).toBe("invalid");
  });

  test("a commit link", () => {
    expect(parseDeploymentRef(`${REPO}/commit/${SHA}`, REPO)).toEqual({
      kind: "commit",
      commitSha: SHA,
    });
  });

  test("a branch link, slashes kept, without the scheme too", () => {
    expect(
      parseDeploymentRef("github.com/colesites/kontinueai/tree/feat/swift-rust", REPO),
    ).toEqual({ kind: "branch", branch: "feat/swift-rust" });
  });

  test("a link to another repository says which one it deploys", () => {
    expect(parseDeploymentRef(`https://github.com/acme/site/commit/${SHA}`, REPO)).toEqual({
      kind: "invalid",
      message: "That link is to acme/site; this project deploys colesites/kontinueai.",
    });
  });

  test("pull requests and bare repository links aren't deployable refs", () => {
    expect(parseDeploymentRef(`${REPO}/pull/24`, REPO)?.kind).toBe("invalid");
    expect(parseDeploymentRef(REPO, REPO)?.kind).toBe("invalid");
  });
});
