import { afterEach, describe, expect, test } from "bun:test";
import type { RouteControl, RouteRequest } from "swift-rust/router";
import { multivrsAuth } from "../src/server";

const ISSUER = "https://acme.auth.example.test";
const CLIENT = "app_test";
const ORIGIN = "https://app.example.com";
const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** A stand-in Auth service that issues real signed tokens. */
async function service() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  const token = async (life = 60) => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => b64(encoder.encode(JSON.stringify(value)));
    const body = `${part({ alg: "ES256", typ: "JWT", kid: "k1" })}.${part({
      iss: ISSUER,
      aud: CLIENT,
      sub: "user_1",
      sid: "sess_1",
      iat: now,
      exp: now + life,
    })}`;
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      encoder.encode(body),
    );
    return `${body}.${b64(new Uint8Array(signature))}`;
  };
  const fetch = async (input: string, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body ?? ""));
    if (input.endsWith("/oauth/token")) {
      return Response.json({
        access_token: await token(),
        expires_in: 60,
        ...(form.get("grant_type") === "authorization_code" ? { refresh_token: "refresh-1" } : {}),
      });
    }
    return Response.json({ keys: [jwk] });
  };
  return { fetch, token };
}

type Service = Awaited<ReturnType<typeof service>>;

const app = (auth: Service) =>
  multivrsAuth({
    issuer: ISSUER,
    clientId: CLIENT,
    signInUrl: "hosted",
    protect: ["/dashboard"],
    fetch: auth.fetch as typeof fetch,
  });

/**
 * The context swift-rust hands proxy.ts and pages. The dev server's cookie
 * jar can set cookies; production's (as of 1.13) can only read them.
 */
function context(path: string, cookies: Record<string, string>, writable: boolean) {
  const url = new URL(`${ORIGIN}${path}`);
  const header = Object.entries(cookies)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("; ");
  const request = new Request(url, { headers: header ? { cookie: header } : {} });
  const jar = new Map(Object.entries(cookies));
  const written: string[] = [];
  const locals = new Map<string, unknown>();
  const ctx = {
    url,
    method: "GET",
    headers: request.headers,
    request,
    params: {},
    searchParams: {},
    runtime: "node",
    locals: {
      get: (key: string) => locals.get(key),
      set: (key: string, v: unknown) => locals.set(key, v),
    },
    cookies: writable
      ? {
          get: (name: string) => jar.get(name),
          set: (name: string, value: string) => {
            jar.set(name, value);
            written.push(name);
          },
          delete: (name: string) => {
            jar.delete(name);
            written.push(`-${name}`);
          },
          all: () => jar,
        }
      : { get: (name: string) => jar.get(name) },
  } as unknown as RouteRequest;
  return { ctx, written };
}

/** Renders "a page" the way swift-rust does: with the request in its route context. */
async function inPage<T>(ctx: RouteRequest, render: () => Promise<T>): Promise<T> {
  const g = globalThis as { __SR_ROUTE_CTX__?: { current: unknown } };
  g.__SR_ROUTE_CTX__ = {
    current: { request: ctx, loaderData: null, actionData: null, loaders: {} },
  };
  try {
    return await render();
  } finally {
    g.__SR_ROUTE_CTX__ = { current: null };
  }
}

const response = (control: RouteControl | undefined) =>
  control?.kind === "response" ? control.response : undefined;

afterEach(() => {
  (globalThis as { __SR_ROUTE_CTX__?: unknown }).__SR_ROUTE_CTX__ = undefined;
});

describe("@multivrs/swift-rust", () => {
  test("signs in through the route handler", async () => {
    const auth = app(await service());
    const started = await auth.handlers.GET({
      request: new Request(`${ORIGIN}/api/auth/sign-in?return_to=/dashboard`),
    });
    expect(started.status).toBe(307);
    const to = new URL(started.headers.get("location") ?? "");
    expect(to.origin).toBe(ISSUER);
    expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback`);
    expect(started.headers.getSetCookie().join()).toContain("mv_pkce=");
  });

  test("proxy sends signed-out people to sign in, and lets signed-in ones through", async () => {
    const service_ = await service();
    const auth = app(service_);
    const out = response(await auth.proxy(context("/dashboard?tab=1", {}, false).ctx));
    expect(out?.headers.get("location")).toBe(
      `${ORIGIN}/api/auth/sign-in?return_to=%2Fdashboard%3Ftab%3D1`,
    );
    expect(await auth.proxy(context("/", {}, false).ctx)).toBeUndefined();

    const { ctx } = context("/dashboard", { mv_at: await service_.token() }, false);
    expect(await auth.proxy(ctx)).toBeUndefined();
    const session = await inPage(ctx, () => auth.auth());
    expect(session?.userId).toBe("user_1");
  });

  test("refreshes through the cookie jar where swift-rust can set cookies", async () => {
    const service_ = await service();
    const auth = app(service_);
    const { ctx, written } = context(
      "/dashboard",
      { mv_at: await service_.token(-5), mv_rt: "refresh-1" },
      true,
    );
    expect(await auth.proxy(ctx)).toBeUndefined();
    expect(written).toEqual(["mv_at"]);
    // The page rendered by this request sees the fresh token.
    expect((await inPage(ctx, () => auth.auth()))?.userId).toBe("user_1");
  });

  test("refreshes with a quick redirect where cookies can only be read", async () => {
    const service_ = await service();
    const auth = app(service_);
    const { ctx } = context(
      "/dashboard?tab=1",
      { mv_at: await service_.token(-5), mv_rt: "refresh-1" },
      false,
    );
    const back = response(await auth.proxy(ctx));
    expect(back?.status).toBe(307);
    expect(back?.headers.get("location")).toBe("/dashboard?tab=1");
    expect(back?.headers.getSetCookie().join()).toMatch(/^mv_at=.*HttpOnly/);
  });

  test("auth() outside a page asks for the request", async () => {
    const service_ = await service();
    const auth = app(service_);
    await expect(auth.auth()).rejects.toThrow("auth(request)");
    const request = new Request(`${ORIGIN}/api/me`, {
      headers: { cookie: `mv_at=${await service_.token()}` },
    });
    expect((await auth.auth(request))?.userId).toBe("user_1");
  });
});
