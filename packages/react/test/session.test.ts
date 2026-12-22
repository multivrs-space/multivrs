import { describe, expect, test } from "bun:test";
import { BrowserSession, type Platform, ServerSession } from "../src/session";

const ISSUER = "https://acme.auth.example.test";
const SITE = "https://app.example.com";

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (life: number, sid = "sess_1") =>
  `${part({ alg: "ES256" })}.${part({ iss: ISSUER, sub: "user_1", sid, exp: Math.floor(Date.now() / 1000) + life })}.sig`;

class Memory {
  items = new Map<string, string>();
  getItem = (key: string) => this.items.get(key) ?? null;
  setItem = (key: string, value: string) => void this.items.set(key, value);
  removeItem = (key: string) => void this.items.delete(key);
}

/** A browser on SITE: storage, the address bar, and every request it made. */
function browser(handle: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const calls: { url: string; body: URLSearchParams }[] = [];
  let queue = Promise.resolve();
  const platform: Platform & { href: string; assigned: string[]; posted: string[] } = {
    href: `${SITE}/notes?page=2`,
    assigned: [],
    posted: [],
    fetch: async (url, init) => {
      calls.push({ url, body: new URLSearchParams(String(init?.body ?? "")) });
      return handle(url, init);
    },
    location: {
      get href() {
        return platform.href;
      },
      assign: (url) => void platform.assigned.push(url),
    },
    replaceUrl: (url) => {
      platform.href = new URL(url, SITE).toString();
    },
    local: new Memory(),
    pending: new Memory(),
    // Like navigator.locks: one at a time.
    exclusive: (_name, task) => {
      const run = queue.then(task);
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    onStorage: () => () => undefined,
    submitPost: (url) => void platform.posted.push(url),
  };
  return { platform, calls };
}

/** Auth's endpoints, rotating refresh tokens the way it does for browsers. */
function auth(life = 60) {
  let next = 1;
  const used = new Set<string>();
  let live = true;
  return async (url: string, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body ?? ""));
    if (url.endsWith("/oauth/userinfo"))
      return Response.json({ sub: "user_1", email: "pat@example.com", email_verified: true });
    if (url.endsWith("/oauth/revoke")) {
      live = false;
      return Response.json({});
    }
    if (url.endsWith("/oauth/token")) {
      const presented = form.get("refresh_token");
      if (!live || (presented && used.has(presented)))
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (presented) used.add(presented);
      return Response.json({
        access_token: jwt(life),
        expires_in: life,
        refresh_token: `rt_${next++}`,
      });
    }
    return new Response("not found", { status: 404 });
  };
}

describe("browser-only apps", () => {
  test("sign in with PKCE, come back, and know who it is", async () => {
    const { platform, calls } = browser(auth());
    const session = new BrowserSession({ issuer: ISSUER, clientId: "app_1" }, platform);
    await session.load();
    expect(session.state()).toMatchObject({ isLoaded: true, isSignedIn: false });

    await session.signIn();
    const to = new URL(platform.assigned[0] ?? "");
    expect(to.origin + to.pathname).toBe(`${ISSUER}/oauth/authorize`);
    expect(to.searchParams.get("redirect_uri")).toBe(`${SITE}/`);
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");

    // Auth sends the browser back with a code.
    platform.href = `${SITE}/?code=c1&state=${to.searchParams.get("state")}&iss=${encodeURIComponent(ISSUER)}`;
    const back = new BrowserSession({ issuer: ISSUER, clientId: "app_1" }, platform);
    await back.load();
    expect(back.state()).toMatchObject({ isSignedIn: true, userId: "user_1", sessionId: "sess_1" });
    expect(back.state().user?.email).toBe("pat@example.com");
    // Back where they started, with the code gone from the address bar.
    expect(platform.href).toBe(`${SITE}/notes?page=2`);
    const exchange = calls.find((call) => call.body.get("grant_type") === "authorization_code");
    expect(exchange?.body.get("code_verifier")?.length).toBeGreaterThan(40);
    expect(exchange?.body.get("client_secret")).toBeNull();
    expect(platform.local.getItem("multivrs:app_1:refresh")).toBe("rt_1");
  });

  test("a code meant for another sign-in is ignored", async () => {
    const { platform, calls } = browser(auth());
    platform.href = `${SITE}/?code=c1&state=someone-elses`;
    const session = new BrowserSession({ issuer: ISSUER, clientId: "app_1" }, platform);
    await session.load();
    expect(session.state().isSignedIn).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/oauth/token"))).toBe(false);
  });

  test("renews once, across racing calls, and keeps the newest refresh token", async () => {
    const { platform, calls } = browser(auth(5));
    platform.local.setItem("multivrs:app_1:refresh", "rt_0");
    const session = new BrowserSession({ issuer: ISSUER, clientId: "app_1" }, platform);
    await session.load();
    expect(session.state().isSignedIn).toBe(true);
    expect(platform.local.getItem("multivrs:app_1:refresh")).toBe("rt_1");

    // Five seconds left is under the margin: the next calls renew, once.
    const refreshes = () =>
      calls.filter((call) => call.body.get("grant_type") === "refresh_token").length;
    const before = refreshes();
    const tokens = await Promise.all([session.getToken(), session.getToken(), session.getToken()]);
    expect(new Set(tokens).size).toBe(1);
    expect(refreshes()).toBe(before + 1);
    expect(platform.local.getItem("multivrs:app_1:refresh")).toBe("rt_2");
  });

  test("a refresh token that stopped working signs out", async () => {
    const { platform } = browser(async () =>
      Response.json({ error: "invalid_grant" }, { status: 400 }),
    );
    platform.local.setItem("multivrs:app_1:refresh", "rt_old");
    const session = new BrowserSession({ issuer: ISSUER, clientId: "app_1" }, platform);
    await session.load();
    expect(session.state()).toMatchObject({ isLoaded: true, isSignedIn: false });
    expect(platform.local.getItem("multivrs:app_1:refresh")).toBeNull();
  });

  test("opens the account page of the app that signed them in", async () => {
    const { platform } = browser(auth());
    const session = new BrowserSession({ issuer: ISSUER, clientId: "app_1" }, platform);
    await session.load();
    await session.openAccount();
    expect(platform.assigned).toEqual([]); // Nobody is signed in.

    platform.local.setItem("multivrs:app_1:refresh", "rt_0");
    await session.openAccount();
    expect(platform.assigned).toEqual([`${ISSUER}/account`]);
  });

  test("signing out ends the session at Auth too", async () => {
    const { platform, calls } = browser(auth());
    platform.local.setItem("multivrs:app_1:refresh", "rt_0");
    const session = new BrowserSession({ issuer: ISSUER, clientId: "app_1" }, platform);
    await session.load();
    await session.signOut({ redirectTo: "/" });
    expect(session.state().isSignedIn).toBe(false);
    expect(platform.local.getItem("multivrs:app_1:refresh")).toBeNull();
    expect(calls.at(-1)?.url).toBe(`${ISSUER}/oauth/revoke`);
    expect(platform.assigned).toEqual(["/"]);
  });
});

describe("apps with a server", () => {
  const server = (life = 60) => {
    const asked: string[] = [];
    let signedIn = true;
    const handle = async (url: string) => {
      asked.push(url);
      if (!signedIn) return Response.json({ signedIn: false });
      return Response.json({
        signedIn: true,
        userId: "user_1",
        sessionId: "sess_1",
        token: jwt(life),
        expiresAt: Math.floor(Date.now() / 1000) + life,
        ...(url.includes("profile=0") ? {} : { user: { id: "user_1", email: "pat@example.com" } }),
      });
    };
    const signOut = () => {
      signedIn = false;
    };
    return { handle, asked, signOut };
  };

  test("asks the server who is signed in, and reuses a fresh token", async () => {
    const backend = server();
    const { platform } = browser(backend.handle);
    const session = new ServerSession({}, platform);
    expect(session.state().isLoaded).toBe(false);
    await session.load();
    expect(session.state()).toMatchObject({ isSignedIn: true, userId: "user_1" });
    expect(session.state().user?.email).toBe("pat@example.com");
    await session.getToken();
    await session.getToken();
    expect(backend.asked).toEqual(["/api/auth/session"]);
  });

  test("opens the account page without being told the Auth address", async () => {
    const { platform } = browser(() =>
      Response.json({ signedIn: true, token: jwt(60), userId: "user_1" }),
    );
    await new ServerSession({}, platform).openAccount();
    expect(platform.assigned).toEqual([`${ISSUER}/account`]);
  });

  test("gets a new token from the server when the old one is nearly spent", async () => {
    const backend = server(5);
    const { platform } = browser(backend.handle);
    const session = new ServerSession({}, platform);
    await session.load();
    await Promise.all([session.getToken(), session.getToken()]);
    expect(backend.asked).toEqual(["/api/auth/session", "/api/auth/session?profile=0"]);
    // Kept the profile from the first answer.
    expect(session.state().user?.email).toBe("pat@example.com");

    backend.signOut();
    expect(await session.getToken()).toBeNull();
    expect(session.state().isSignedIn).toBe(false);
  });

  test("starts from what the server rendered, and uses its sign-in routes", async () => {
    const { platform } = browser(server().handle);
    const session = new ServerSession({ basePath: "/auth", initial: null }, platform);
    expect(session.state()).toMatchObject({ isLoaded: true, isSignedIn: false });
    await session.signIn({ signUp: true });
    expect(platform.assigned).toEqual(["/auth/sign-up?return_to=%2Fnotes%3Fpage%3D2"]);
    await session.signOut();
    expect(platform.posted).toEqual(["/auth/sign-out"]);
  });
});
