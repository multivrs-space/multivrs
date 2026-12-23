import { describe, expect, test } from "bun:test";
import { createWebAuth, type WebAuthOptions } from "../src/web";

const ORIGIN = "https://app.example.com";
const jwt = `${btoa("{}")}.${btoa(JSON.stringify({ sub: "user_1", sid: "sess_1", exp: 9e9 }))}.x`;

/** A stand-in Auth, and what it was asked. */
function site(answer: () => Response, options: WebAuthOptions = {}) {
  const asked: { url: string; init?: RequestInit }[] = [];
  const auth = createWebAuth({
    issuer: "https://acme.auth.example.test",
    clientId: "app_test",
    secretKey: "sk_test_1",
    signInUrl: "/sign-in",
    fetch: async (url, init) => {
      asked.push({ url, init });
      return answer();
    },
    ...options,
  });
  const post = (step: string, body: unknown, headers: Record<string, string> = {}) =>
    auth.handle(
      new Request(`${ORIGIN}/api/auth/flow?step=${step}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
        body: JSON.stringify(body),
      }),
    );
  return { asked, auth, post };
}
const signedIn = () =>
  Response.json({ status: "signed_in", access_token: jwt, refresh_token: "rt_1", expires_in: 60 });

describe("the app's own sign-in form", () => {
  test("keeps the tokens in cookies and out of the answer", async () => {
    const { asked, post } = site(signedIn);
    const response = await post(
      "password",
      { identifier: "pat@example.com", password: "pw", extra: 1 },
      { "x-forwarded-for": "6.6.6.6, 203.0.113.9" },
    );
    expect(await response.json()).toEqual({ status: "signed_in" });
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    for (const cookie of cookies) expect(cookie).toContain("HttpOnly; Secure; SameSite=Lax");
    const headers = new Headers(asked[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer sk_test_1");
    // The address the proxy saw, not the one the visitor claimed.
    expect(headers.get("x-multivrs-client-ip")).toBe("203.0.113.9");
    expect(JSON.parse(String(asked[0]?.init?.body))).toEqual({
      identifier: "pat@example.com",
      password: "pw",
    });
  });

  test("answers only this site's own pages", async () => {
    const { asked, post } = site(signedIn);
    expect((await post("password", {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post("password", {}, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post("password", {}, { "content-type": "text/plain" })).status).toBe(400);
    expect((await post("../users", {})).status).toBe(400);
    expect((await post("toString", {})).status).toBe(400);
    expect(asked).toHaveLength(0);
  });

  test("passes on what the visitor can act on, and hides what they can't", async () => {
    const wrong = { error: { code: "refused", message: "That code is incorrect." } };
    const refused = await site(() => Response.json(wrong, { status: 400 })).post("code/verify", {});
    expect([refused.status, await refused.json()]).toEqual([400, wrong]);
    const error = console.error;
    console.error = () => undefined;
    const badKey = await site(() => Response.json({}, { status: 401 })).post("code", {});
    console.error = error;
    expect(badKey.status).toBe(503);
    expect(badKey.headers.getSetCookie()).toHaveLength(0);
  });

  test("a passkey is asked for by the site they're on", async () => {
    const asks = {
      status: "use_passkey",
      step: "tok",
      passkey: { publicKey: { challenge: "AA" } },
    };
    const { asked, post } = site(() => Response.json(asks));
    const spoofed = { "x-multivrs-origin": "https://evil.example" };
    expect(await (await post("passkey/start", {}, spoofed)).json()).toEqual(asks);
    expect(new Headers(asked[0]?.init?.headers).get("x-multivrs-origin")).toBe(ORIGIN);
    await post("passkey/finish", { step: "tok", credential: { id: "x" }, extra: 1 });
    expect(JSON.parse(String(asked[1]?.init?.body))).toEqual({
      step: "tok",
      credential: { id: "x" },
    });
  });

  test("takes a body the framework has already read", async () => {
    const { auth } = site(signedIn);
    const request = () =>
      new Request(`${ORIGIN}/api/auth/flow?step=code`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
      });
    expect((await auth.handle(request(), { email: "a@b.co" })).status).toBe(200);
    expect((await auth.handle(request(), '{"email":"a@b.co"}')).status).toBe(200);
  });

  test("people are sent to the app's own page", async () => {
    const { auth } = site(signedIn, { protect: () => true });
    const to = async (path: string) =>
      (await auth.handle(new Request(`${ORIGIN}/api/auth/${path}`))).headers.get("location") ?? "";
    expect(await to("sign-in?return_to=/a")).toBe(`${ORIGIN}/sign-in?return_to=%2Fa`);
    expect(await to("sign-up")).toBe(`${ORIGIN}/sign-in?sign_up=1`);
    expect(await to("sign-in?hosted=1")).toBe(`${ORIGIN}/sign-in`);
    expect(await to("sign-in?provider=google")).toContain("provider=google");
    // Only a form can finish what's left after a provider.
    expect(await to("sign-in?provider=google")).not.toContain("in_app");
    expect(await to("sign-in?provider=google&from=/sign-in")).toContain("in_app=1");
    expect(auth.isProtected("/sign-in")).toBe(false);
    expect(auth.isProtected("/dashboard")).toBe(true);
    expect(() =>
      site(signedIn, { signInUrl: "https://evil.example" }).auth.isProtected("/"),
    ).toThrow();
  });

  test("that page is /sign-in, unless the app picks another or ours", async () => {
    const to = async (signInUrl?: string, action = "sign-in") => {
      const { auth } = site(signedIn, { signInUrl });
      const answer = await auth.handle(new Request(`${ORIGIN}/api/auth/${action}`));
      return answer.headers.get("location") ?? "";
    };
    expect(await to(undefined)).toBe(`${ORIGIN}/sign-in`);
    expect(await to("")).toBe(`${ORIGIN}/sign-in`);
    expect(await to("/join", "sign-up")).toBe(`${ORIGIN}/join?sign_up=1`);
    expect(await to("hosted")).toContain("/oauth/authorize");
    expect(await to("hosted", "sign-up")).toContain("/oauth/authorize");
  });

  test("what's left after a provider is finished in the form", async () => {
    let answer = (): Response => Response.json({});
    const { asked, auth } = site(() => answer());
    const jar = (response: Response) =>
      response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; ");
    const press = async (query = "step=st_1") => {
      const start = await auth.handle(
        new Request(`${ORIGIN}/api/auth/sign-in?provider=google&from=/join&return_to=/a`),
      );
      const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
      return auth.handle(
        new Request(`${ORIGIN}/api/auth/callback?${query}&state=${state}`, {
          headers: { cookie: jar(start) },
        }),
      );
    };

    answer = signedIn;
    const straight = await press();
    expect(straight.headers.get("location")).toBe(`${ORIGIN}/a`);
    expect(jar(straight)).toContain("mv_rt=rt_1");
    const sent = asked.at(-1);
    expect(sent?.url).toEndWith("/v1/flow/arrive");
    expect(JSON.parse(String(sent?.init?.body)).code_verifier).toBeString();

    answer = () => Response.json({ status: "accept_terms", step: "st_2" });
    const back = await press();
    expect(back.headers.get("location")).toBe(`${ORIGIN}/join?return_to=%2Fa`);
    expect(jar(back)).not.toContain("mv_rt=");
    answer = () => Response.json({ name: "Acme", providers: [] });
    const options = (query: string) =>
      auth.handle(
        new Request(`${ORIGIN}/api/auth/flow${query}`, { headers: { cookie: jar(back) } }),
      );
    expect((await options("?words=1")).headers.getSetCookie()).toHaveLength(0);
    const shown = await options("");
    expect((await shown.json()).next).toEqual({ status: "accept_terms", step: "st_2" });
    expect(shown.headers.getSetCookie().join()).toContain("mv_next=; Path=/api/auth; Max-Age=0");

    answer = () =>
      Response.json({ error: { code: "expired", message: "Too slow." } }, { status: 400 });
    expect(decodeURIComponent(jar(await press()))).toContain("mv_notice=Too slow.");
    expect(decodeURIComponent(jar(await press("outcome=waiting")))).toContain('"waiting"');
  });

  test("a browser is marked, so links in emails know who asked", async () => {
    const { asked, auth, post } = site(() => Response.json({ status: "check_email" }));
    const first = await post("code&return_to=/caf%C3%A9?a=1", { email: "a@b.co" });
    const mark = first.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    expect(mark).toStartWith("mv_browser=");
    const headers = new Headers(asked[0]?.init?.headers);
    expect(headers.get("x-multivrs-browser")).toBe(mark.split("=")[1] ?? "");
    expect(headers.get("x-multivrs-return-to")).toBe("/caf%C3%A9?a=1");
    const again = await post("link", { token: "t" }, { cookie: mark });
    expect(again.headers.getSetCookie()).toHaveLength(0);
    expect(new Headers(asked[1]?.init?.headers).get("x-multivrs-browser")).toBe(
      mark.split("=")[1] ?? "",
    );
    // The callback's own step isn't for the form.
    expect((await post("arrive", { step: "s" })).status).toBe(400);
    expect(auth.isProtected("/sign-in")).toBe(false);
  });

  test("a Google sign-in that fails comes back to the form, which says why once", async () => {
    const { auth } = site(() => Response.json({ name: "Acme", providers: [] }));
    const start = await auth.handle(
      new Request(`${ORIGIN}/api/auth/sign-in?provider=google&from=/join&return_to=/a`),
    );
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
    const jar = (response: Response) =>
      response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
    const back = await auth.handle(
      new Request(
        `${ORIGIN}/api/auth/callback?error=access_denied&error_description=By+invitation&state=${state}`,
        { headers: { cookie: jar(start).join("; ") } },
      ),
    );
    expect(back.headers.get("location")).toBe(`${ORIGIN}/join?return_to=%2Fa`);
    const options = await auth.handle(
      new Request(`${ORIGIN}/api/auth/flow`, { headers: { cookie: jar(back).join("; ") } }),
    );
    expect((await options.json()).notice).toBe("By invitation");
    expect(options.headers.getSetCookie()[0]).toContain("Max-Age=0");
  });
});
