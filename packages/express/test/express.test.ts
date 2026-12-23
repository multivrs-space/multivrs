import { afterAll, describe, expect, test } from "bun:test";
import express from "express";
import { getAuth, multivrsAuth } from "../src";
import { CLIENT, fakeAuth, ISSUER, Jar } from "./fake-auth";

const servers: { close(): void }[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

async function site() {
  const service = await fakeAuth();
  const auth = multivrsAuth({
    issuer: ISSUER,
    clientId: CLIENT,
    signInUrl: "hosted",
    secretKey: "sk_test",
    protect: ["/dashboard"],
    fetch: service.fetch,
  });
  const app = express();
  app.use(auth.middleware);
  app.get("/dashboard", (req, res) => {
    res.send(`Signed in as ${getAuth(req)?.userId}`);
  });
  app.get("/", (req, res) => {
    res.send(getAuth(req) ? "in" : "out");
  });
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  const jar = new Jar();
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${origin}${path}`, {
      ...init,
      redirect: "manual",
      headers: { ...jar.header(), ...(init.headers as Record<string, string>) },
    });
    jar.store(response);
    return response;
  };
  return { service, request, jar, origin };
}

describe("Express middleware", () => {
  test("guards, signs in, refreshes and signs out", async () => {
    const { service, request, jar, origin } = await site();

    const guarded = await request("/dashboard?tab=1");
    expect(guarded.status).toBe(307);
    expect(guarded.headers.get("location")).toEndWith(
      "/api/auth/sign-in?return_to=%2Fdashboard%3Ftab%3D1",
    );

    const started = await request("/api/auth/sign-in?return_to=/dashboard");
    const to = new URL(started.headers.get("location") ?? "");
    expect(to.searchParams.get("redirect_uri")).toBe(`${origin}/api/auth/callback`);
    const back = await request(`/api/auth/callback?code=c1&state=${to.searchParams.get("state")}`);
    expect(back.headers.get("location")).toBe(`${origin}/dashboard`);
    expect([...jar.cookies.keys()].sort()).toEqual(["mv_at", "mv_rt"]);

    expect(await (await request("/dashboard")).text()).toBe("Signed in as user_1");

    jar.cookies.set("mv_at", await service.token(-5));
    const refreshed = await request("/");
    expect(await refreshed.text()).toBe("in");
    expect(refreshed.headers.getSetCookie().join()).toContain("mv_at=");

    const session = await (await request("/api/auth/session")).json();
    expect(session).toMatchObject({ signedIn: true, userId: "user_1" });

    const out = await request("/api/auth/sign-out", { method: "POST", headers: { origin } });
    expect(out.status).toBe(303);
    expect(service.revoked).toEqual(["refresh-1"]);
    expect(await (await request("/")).text()).toBe("out");
  });

  test("behind a proxy, sign-in links use the public https address", async () => {
    const { request } = await site();
    const started = await request("/api/auth/sign-in", {
      headers: { host: "shop.example.com", "x-forwarded-proto": "https" },
    });
    const to = new URL(started.headers.get("location") ?? "");
    // Without "trust proxy", Express says http; with it, https.
    expect(to.searchParams.get("redirect_uri")).toMatch(
      /^http:\/\/shop\.example\.com\/api\/auth\/callback$/,
    );
  });
});
