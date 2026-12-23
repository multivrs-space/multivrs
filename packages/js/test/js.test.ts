import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { sdk } from "../package.json";
import type { Multivrs } from "../src";
import { ADA, openPage, site, type, until } from "./page";

type Sdk = typeof import("../src");
const root = join(import.meta.dir, "..");
const behind = site();
let out: string;
let multivrs: Multivrs;

// The screens as they're published: React's place is taken by something small.
beforeAll(async () => {
  out = mkdtempSync(join(root, "test/.built-"));
  await build({
    absWorkingDir: root,
    alias: sdk.alias,
    bundle: true,
    entryPoints: ["src/index.ts"],
    external: ["@multivrs/auth", "@multivrs/data", "@multivrs/realtime", "@multivrs/storage"],
    format: "esm",
    jsx: "automatic",
    outdir: out,
    splitting: true,
  });
  openPage(behind);
  const { createMultivrs } = (await import(join(out, "index.js"))) as Sdk;
  multivrs = createMultivrs({ data: { key: "pk_data_x", url: "https://data.example.com" } });
});
afterAll(() => rmSync(out, { force: true, recursive: true }));

const place = () => document.body.appendChild(document.createElement("div"));

describe("without a framework", () => {
  test("nobody is signed in at first", async () => {
    expect((await multivrs.ready()).isSignedIn).toBe(false);
    expect(await multivrs.getToken()).toBeNull();
  });

  test("the sign-in screen works, wrong password and all", async () => {
    const seen: (string | null)[] = [];
    multivrs.subscribe(({ userId }) => seen.push(userId));
    const at = place();
    const shown = multivrs.show("sign-in", at, { redirectTo: "/home", title: "Welcome" });
    const password = () => at.querySelector('input[name="password"]');
    await until(password, "the form");
    expect(at.textContent).toContain("Welcome");
    expect(at.textContent).toContain("Google");

    const submit = async (given: string) => {
      type(at.querySelector('input[name="email"]'), ADA.email);
      type(password(), given);
      // What was typed has to reach the form first.
      await new Promise((resolve) => setTimeout(resolve, 20));
      at.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    };
    await submit("wrong");
    await until(() => at.textContent?.includes("incorrect"), "the refusal");
    await until(
      () => !at.querySelector<HTMLButtonElement>(".mv-form-main")?.disabled,
      "the button",
    );
    await submit("correct horse");
    await until(() => multivrs.session.isSignedIn, "the session");
    expect(seen).toContain(ADA.id);
    expect(multivrs.session.user?.name).toBe(ADA.name);
    expect(await multivrs.getToken()).toContain(".");
    shown.remove();
    expect(at.innerHTML).toBe("");
  });

  test("the user button has their name and takes new options", async () => {
    const at = place();
    const shown = multivrs.show("user-button", at, { showName: true });
    await until(() => at.textContent?.includes("Ada"), "their name");
    shown.update({ links: [{ href: "/billing", label: "Billing" }], showName: true });
    await until(() => at.innerHTML.includes("/billing"), "the link");
    shown.remove();
  });

  test("a screen taken away before it loads never shows", async () => {
    const at = place();
    multivrs.show("user-profile", at).remove();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(at.innerHTML).toBe("");
  });

  test("one database client for the page", () => {
    expect(multivrs.data).toBe(multivrs.data);
    expect(multivrs.database({ key: "pk_other", url: "https://data.example.com" })).not.toBe(
      multivrs.data,
    );
  });
});
