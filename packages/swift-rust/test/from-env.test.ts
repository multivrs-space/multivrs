import { expect, test } from "bun:test";
import type { RouteControl, RouteRequest } from "swift-rust/router";

const ISSUER = "https://acme.auth.example.test";
const ORIGIN = "https://app.example.com";
process.env.MULTIVRS_AUTH_ISSUER = ISSUER;
process.env.MULTIVRS_AUTH_CLIENT_ID = "app_env";

const { auth, multivrsProxy } = await import("../src/server");
const { GET } = await import("../src/handlers");

function context(path: string): RouteRequest {
  const url = new URL(`${ORIGIN}${path}`);
  const request = new Request(url);
  const locals = new Map<string, unknown>();
  return {
    url,
    method: "GET",
    headers: request.headers,
    request,
    params: {},
    searchParams: {},
    runtime: "node",
    locals: { get: (k: string) => locals.get(k), set: (k: string, v: unknown) => locals.set(k, v) },
    cookies: { get: () => undefined },
  } as unknown as RouteRequest;
}

const response = (control: RouteControl | undefined) =>
  control?.kind === "response" ? control.response : undefined;

test("proxy.ts, the route file and auth() work from env alone", async () => {
  const proxy = multivrsProxy({ protect: ["/dashboard"] });
  expect(await proxy(context("/"))).toBeUndefined();

  const blocked = response(await proxy(context("/dashboard/settings?tab=1")));
  expect(blocked?.status).toBe(307);
  const signIn = new URL(blocked?.headers.get("location") ?? "", ORIGIN);
  expect(signIn.pathname).toBe("/api/auth/sign-in");
  expect(signIn.searchParams.get("return_to")).toBe("/dashboard/settings?tab=1");

  const started = await GET({
    request: new Request(`${ORIGIN}${signIn.pathname}${signIn.search}`),
  });
  expect(started.status).toBe(307);
  const to = new URL(started.headers.get("location") ?? "");
  expect(to.origin).toBe(ISSUER);
  expect(to.searchParams.get("client_id")).toBe("app_env");

  expect(await auth(new Request(`${ORIGIN}/`))).toBeNull();
});
