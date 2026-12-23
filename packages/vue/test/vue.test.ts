import { describe, expect, test } from "bun:test";
import { ADA, openPage, site, until } from "../../js/test/page";

const behind = site();
openPage(behind);
const { createApp, defineComponent, h, nextTick, ref } = await import("vue");
const sdk = await import("../src");
const { useLive } = await import("../src/data");

const place = () => document.body.appendChild(document.createElement("div"));

describe("Vue", () => {
  test("composables and components follow the session", async () => {
    const multivrs = sdk.createMultivrs();
    const at = place();
    const Page = defineComponent(() => {
      const { isLoaded, userId } = sdk.useAuth();
      const { user } = sdk.useUser();
      return () => [
        h("p", isLoaded.value ? `id:${userId.value}` : "waiting"),
        h("p", `name:${user.value?.name}`),
        h(sdk.SignedOut, null, () => h(sdk.SignInButton, { class: "go" })),
        h(sdk.SignedIn, null, () => "members only"),
        h(sdk.Protect, { role: "admin" }, { default: () => "admins", fallback: () => "not admin" }),
      ];
    });
    const app = createApp(Page).use(multivrs);
    app.mount(at);
    await until(() => at.textContent?.includes("id:null"), "the answer");
    expect(at.querySelector("button.go")?.textContent).toBe("Sign in");
    expect(at.textContent).not.toContain("members only");

    behind.signIn();
    await multivrs.source.load();
    await until(() => at.textContent?.includes(`name:${ADA.name}`), "their name");
    expect(at.textContent).toContain("members only");
    expect(at.textContent).toContain("not admin");
    expect(at.querySelector("button.go")).toBeNull();
    app.unmount();
  });

  test("useMultivrs says what to do when it isn't set up", () => {
    expect(() => sdk.useMultivrs()).toThrow("app.use(createMultivrs");
  });

  test("useLive watches, asks again when its query changes, and stops", async () => {
    const at = place();
    const room = ref("a");
    const heard: string[] = [];
    // Stands in for a query: it answers with its own name.
    const query = (name: string) => ({
      key: name,
      live(listener: (rows: string[]) => void) {
        heard.push(`watch ${name}`);
        listener([name]);
        return { preview: (saving: unknown) => saving, stop: () => heard.push(`stop ${name}`) };
      },
    });
    const Page = defineComponent(() => {
      const { rows } = useLive(() => query(room.value) as never);
      return () => h("p", (rows.value as string[] | null)?.join() ?? "none");
    });
    const app = createApp(Page).use(sdk.createMultivrs());
    app.mount(at);
    await nextTick();
    expect(at.textContent).toBe("a");
    room.value = "b";
    await nextTick();
    await nextTick();
    expect(at.textContent).toBe("b");
    app.unmount();
    expect(heard).toEqual(["watch a", "stop a", "watch b", "stop b"]);
  });
});
