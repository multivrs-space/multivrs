import { describe, expect, test } from "bun:test";
import { ADA, openPage, site, until } from "../../js/test/page";
import { compileSvelte } from "./compile";

const behind = site();
openPage(behind);
compileSvelte("client");
const { flushSync, mount, unmount } = await import("svelte");
const { default: Page } = await import("./Page.svelte" as string);
const { default: Rows } = await import("./Rows.svelte" as string);

const place = () => document.body.appendChild(document.createElement("div"));

describe("Svelte", () => {
  test("components follow the session", async () => {
    const at = place();
    const page = mount(Page, { props: { options: {} }, target: at });
    await until(() => at.querySelector("button.go"), "the button");
    expect(at.querySelector("button.go")?.textContent).toBe("Sign in");
    expect(at.textContent).not.toContain("members only");
    behind.signIn();
    await unmount(page);

    const again = mount(Page, { props: { options: {} }, target: at });
    await until(() => at.textContent?.includes("members only"), "the member's part");
    expect(at.textContent).toContain("not admin");
    expect(at.querySelector("button.go")).toBeNull();
    await until(() => at.querySelector(".me")?.textContent?.includes("Ada"), "the user button");
    await unmount(again);
  });

  test("useLive watches, asks again when its query changes, and stops", async () => {
    const heard: string[] = [];
    const query = (name: string) => ({
      key: name,
      live(listener: (rows: string[]) => void) {
        heard.push(`watch ${name}`);
        listener([name]);
        return { preview: (saving: unknown) => saving, stop: () => heard.push(`stop ${name}`) };
      },
    });
    const at = place();
    const { box } = await import("./box.svelte.ts" as string);
    const room = box("a");
    const page = mount(Rows, {
      props: {
        query,
        get room() {
          return room.value;
        },
      },
      target: at,
    });
    flushSync();
    expect(at.querySelector("p")?.textContent).toBe("a");
    room.value = "b";
    flushSync();
    expect(at.querySelector("p")?.textContent).toBe("b");
    await until(() => at.textContent?.includes(ADA.name), "their name");
    await unmount(page);
    expect(heard).toEqual(["watch a", "stop a", "watch b", "stop b"]);
  });
});
