// The same visit in every framework: its test says how to make a request.

import { expect } from "bun:test";
import { CLIENT, fakeAuth, ISSUER, Jar } from "../../hono/test/fake-auth";

export const settings = {
  clientId: CLIENT,
  signInUrl: "hosted",
  issuer: ISSUER,
  protect: ["/dashboard"],
  secretKey: "sk_test",
};

type Ask = (request: Request) => Response | Promise<Response>;
type Service = Awaited<ReturnType<typeof fakeAuth>>;

/** `/` answers "in" or "out", and `/dashboard` "Signed in as …". */
export async function visit(make: (service: Service) => Ask | Promise<Ask>) {
  const service = await fakeAuth();
  const ask = await make(service);
  const jar = new Jar();
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await ask(
      new Request(`http://localhost:3000${path}`, {
        ...init,
        headers: { ...jar.header(), ...(init.headers as Record<string, string>) },
      }),
    );
    jar.store(response);
    return response;
  };

  const guarded = await request("/dashboard?tab=1");
  expect(guarded.status).toBe(307);
  expect(guarded.headers.get("location")).toEndWith(
    "/api/auth/sign-in?return_to=%2Fdashboard%3Ftab%3D1",
  );
  expect(await (await request("/")).text()).toBe("out");

  const started = await request("/api/auth/sign-in?return_to=/dashboard");
  const state = new URL(started.headers.get("location") ?? "").searchParams.get("state");
  const back = await request(`/api/auth/callback?code=c1&state=${state}`);
  expect(back.headers.get("location")).toBe("http://localhost:3000/dashboard");
  // Two cookies, not one with both in it.
  expect([...jar.cookies.keys()].sort()).toEqual(["mv_at", "mv_rt"]);
  expect(await (await request("/dashboard")).text()).toBe("Signed in as user_1");

  // An expired token is refreshed on the way, and the browser gets it.
  jar.cookies.set("mv_at", await service.token(-5));
  const refreshed = await request("/");
  expect(await refreshed.text()).toBe("in");
  expect(refreshed.headers.getSetCookie().join()).toContain("mv_at=");

  // The browser's part asks who is signed in.
  const session = await (await request("/api/auth/session")).json();
  expect(session).toMatchObject({ signedIn: true, userId: "user_1" });

  // A step of the sign-in form has its body read, whatever parsers there are.
  const step = await request("/api/auth/flow?step=password", {
    body: JSON.stringify({ identifier: "pat@example.com", password: "x" }),
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    method: "POST",
  });
  expect([200, 400, 401, 502]).toContain(step.status);

  const out = await request("/api/auth/sign-out", {
    headers: { origin: "http://localhost:3000" },
    method: "POST",
  });
  expect(out.status).toBe(303);
  expect(service.revoked).toEqual(["refresh-1"]);
  expect(await (await request("/")).text()).toBe("out");
}
