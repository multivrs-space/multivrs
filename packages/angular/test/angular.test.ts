import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ADA, openPage, site, until } from "../../js/test/page";

const root = join(import.meta.dir, "..");
const behind = site();
let out: string;

// Compiled by Angular's own compiler, as it's published.
beforeAll(() => {
  out = mkdtempSync(join(root, "test/.built-"));
  const ngc = join(root, "node_modules/.bin/ngc");
  const flags = ["-p", "test/tsconfig.json", "--outDir", out, "--rootDir", "."];
  const run = Bun.spawnSync([ngc, ...flags], { cwd: root });
  if (run.exitCode) throw new Error(run.stdout.toString() + run.stderr.toString());
}, 90_000);
afterAll(() => rmSync(out, { force: true, recursive: true }));

describe("Angular", () => {
  test("signals, directives and screens follow the session", async () => {
    openPage(behind);
    const at = document.body.appendChild(document.createElement("app-root"));
    // Finishes what a library leaves for the app's build to do.
    await import("@angular/compiler");
    const app = (await import(join(out, "test/app.js"))) as typeof import("./app");
    const first = await app.start();
    await until(() => at.querySelector("button.go"), "the button");
    expect(at.textContent).not.toContain("members only");
    expect(at.querySelector("i")?.textContent).toBe("nobody");
    expect(at.querySelector("b")?.textContent).toBe("a");
    app.room.set("b");
    await until(() => at.querySelector("b")?.textContent === "b", "the other room");
    first.destroy();
    expect(app.heard).toEqual(["watch a", "stop a", "watch b", "stop b"]);

    behind.signIn();
    const again = document.body.appendChild(document.createElement("app-root"));
    const second = await app.start();
    await until(() => again.textContent?.includes("members only"), "the member's part");
    expect(again.textContent).toContain("not admin");
    expect(again.querySelector("i")?.textContent).toBe(ADA.name);
    expect(again.querySelector("button.go")).toBeNull();
    await until(
      () => again.querySelector("mv-user-button")?.textContent?.includes("Ada"),
      "the user button",
    );
    second.destroy();
  }, 30_000);
});
