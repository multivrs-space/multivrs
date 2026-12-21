import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getAuth, multivrsAuth } from "../src";
import { CLIENT, fakeAuth, ISSUER, Jar } from "./fake-auth";

async function site() {
  const service = await fakeAuth();
  const auth = multivrsAuth({
    issuer: ISSUER,
    clientId: CLIENT,
    secretKey: "sk_test",
    protect: ["/dashboard"],
    fetch: service.fetch,
  });
  const app = new Hono();
  app.use(auth.middleware);
  app.get("/dashboard", (c) => c.text(`Signed in as ${getAuth(c)?.userId}`));
  app.get("/", (c) => c.text(getAuth(c) ? "in" : "out"));
  const jar = new Jar();
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await app.request(`http://localhost:3000${path}`, {
      ...init,
      headers: { ...jar.header(), ...(init.headers as Record<string, string>) },
    });
    jar.store(response);
    return response;
  };
  return { service, request, jar };
}

describe("Hono middleware", () => {
  test("guards, signs in, refreshes and signs out", async () => {
    const { service, request, jar } = await site();

    const guarded = await request("/dashboard?tab=1");
    expect(guarded.status).toBe(307);
    expect(guarded.headers.get("location")).toEndWith(
      "/api/auth/sign-in?return_to=%2Fdashboard%3Ftab%3D1",
    );

    const started = await request("/api/auth/sign-in?return_to=/dashboard");
    const state = new URL(started.headers.get("location") ?? "").searchParams.get("state");
    const back = await request(`/api/auth/callback?code=c1&state=${state}`);
    expect(back.headers.get("location")).toBe("http://localhost:3000/dashboard");
    expect([...jar.cookies.keys()].sort()).toEqual(["mv_at", "mv_rt"]);

    expect(await (await request("/dashboard")).text()).toBe("Signed in as user_1");

    // An expired token is refreshed on the way, and the browser gets it.
    jar.cookies.set("mv_at", await service.token(-5));
    const refreshed = await request("/");
    expect(await refreshed.text()).toBe("in");
    expect(refreshed.headers.getSetCookie().join()).toContain("mv_at=");

    // React asks who is signed in.
    const session = await (await request("/api/auth/session")).json();
    expect(session).toMatchObject({ signedIn: true, userId: "user_1" });

    const out = await request("/api/auth/sign-out", {
      method: "POST",
      headers: { origin: "http://localhost:3000" },
    });
    expect(out.status).toBe(303);
    expect(service.revoked).toEqual(["refresh-1"]);
    expect(await (await request("/")).text()).toBe("out");
  });
});
