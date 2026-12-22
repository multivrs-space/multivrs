import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { MultivrsProvider, SignIn, SignUp } from "../src";
import { BrowserSession, type Platform, ServerSession } from "../src/session";
import { landing, withHeading } from "../src/sign-in";

function platform(answers: (url: string) => Response): Platform & { gone: string[] } {
  const store = () => {
    const kept = new Map<string, string>();
    return {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    };
  };
  const gone: string[] = [];
  return {
    gone,
    fetch: async (url) => answers(url),
    location: { href: "https://app.example.com/join?x=1", assign: (url) => void gone.push(url) },
    replaceUrl: () => undefined,
    local: store(),
    pending: store(),
    exclusive: (_name, task) => task(),
    onStorage: () => () => undefined,
    submitPost: () => undefined,
  };
}

describe("SignIn", () => {
  test("renders on a server before it knows the app", () => {
    const page = (form: React.ReactNode) =>
      renderToString(<MultivrsProvider initialSession={null}>{form}</MultivrsProvider>);
    expect(page(<SignIn title="Welcome back" />)).toContain("Welcome back");
    expect(page(<SignUp />)).toContain("Create your account");
  });

  test("only ever lands on this site", () => {
    expect(landing(undefined, "?return_to=/a?b=1")).toBe("/a?b=1");
    expect(landing("/home", "?return_to=/a")).toBe("/home");
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example", "javascript:x"])
      expect(landing(undefined, `?return_to=${encodeURIComponent(bad)}`)).toBe("/");
  });

  test("the other page is told where they were heading", () => {
    expect(withHeading("/sign-up", "?return_to=%2Fa")).toBe("/sign-up?return_to=%2Fa");
    expect(withHeading("/sign-up?plan=pro", "?return_to=/a")).toBe(
      "/sign-up?plan=pro&return_to=%2Fa",
    );
    expect(withHeading("/sign-up", "")).toBe("/sign-up");
  });

  test("with a server, a finished step loads the session", async () => {
    const browser = platform((url) =>
      url.includes("/flow")
        ? Response.json({ status: "signed_in" })
        : Response.json({ signedIn: true, token: "t", userId: "user_1", sessionId: "s" }),
    );
    const session = new ServerSession({}, browser);
    await session.form.step("password", {});
    expect(session.state().isSignedIn).toBe(true);
    await session.form.provider("google", "/a");
    expect(browser.gone).toEqual(["/api/auth/sign-in?provider=google&return_to=%2Fa&from=%2Fjoin"]);
  });

  test("without a server, what's left after a provider waits for the form", async () => {
    const browser = platform((url) =>
      url.endsWith("/v1/flow/arrive")
        ? Response.json({ status: "second_factor", step: "st_2" })
        : Response.json({ name: "Acme", providers: [] }),
    );
    const options = { issuer: "https://a.example", clientId: "app_1", signInUrl: "/join" };
    const session = new BrowserSession(options, browser);
    await session.load();
    await session.form.provider("google", "/a");
    const away = new URL(browser.gone[0] ?? "");
    expect(away.searchParams.get("in_app")).toBe("1");
    browser.location.href = `https://app.example.com/?step=st_1&state=${away.searchParams.get("state")}`;
    const back = new BrowserSession(options, browser);
    await back.load();
    expect(browser.gone[1]).toBe("/join?x=1");
    expect((await back.form.options()).next).toEqual({ status: "second_factor", step: "st_2" });
    expect((await back.form.options()).next).toBeNull();
  });

  test("a refusal keeps its words", async () => {
    const refused = { error: { code: "refused", message: "That code is incorrect." } };
    const session = new ServerSession(
      {},
      platform(() => Response.json(refused, { status: 400 })),
    );
    await expect(session.form.step("code/verify", {})).rejects.toThrow("That code is incorrect.");
  });

  test("without a server, signing in opens the app's own page", async () => {
    const browser = platform(() => Response.json({}));
    const session = new BrowserSession(
      { issuer: "https://a.example", clientId: "app_1", signInUrl: "/sign-in" },
      browser,
    );
    await session.signIn({ returnTo: "/a" });
    expect(browser.gone).toEqual(["/sign-in?return_to=%2Fa"]);
  });
});
