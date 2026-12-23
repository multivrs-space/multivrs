import { expect, test } from "bun:test";
import { join } from "node:path";

// Rendering on a server uses another build of Svelte, so it gets a process of
// its own.
test("a server renders for who is signed in, without asking anyone", async () => {
  const run = Bun.spawnSync(["bun", join(import.meta.dir, "render.ts")]);
  const [out, member] = run.stdout.toString().split("\n---\n");
  expect(run.stderr.toString()).toBe("");
  expect(out).toContain("Sign in");
  expect(out).not.toContain("members only");
  expect(member).toContain("members only");
});
