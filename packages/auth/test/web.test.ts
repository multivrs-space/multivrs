import { describe, expect, test } from "bun:test";
import { base64UrlEncode } from "../src/jwt";
import { createWebAuth, type WebAuthOptions } from "../src/web";

const ISSUER = "https://acme.auth.example.test";
const CLIENT = "app_test";
const ORIGIN = "https://app.example.com";
const encoder = new TextEncoder();

/** A stand-in Auth service that issues real signed tokens. */
async function service() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  const token = async (life = 60) => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => base64UrlEncode(encoder.encode(JSON.stringify(value)));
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
    return `${body}.${base64UrlEncode(new Uint8Array(signature))}`;
  };
  const revoked: string[] = [];
  let live = true;
  const fetch = async (input: string, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body ?? ""));
    if (input.endsWith("/oauth/revoke")) {
      revoked.push(form.get("token") ?? "");
      live = false;
      return Response.json({});
    }
    if (input.endsWith("/oauth/userinfo")) {
      return Response.json({
        sub: "user_1",
        email: "pat@example.com",
        email_verified: true,
        name: "Pat",
        picture: "https://example.com/pat.png",
      });
    }
    if (input.endsWith("/oauth/token")) {
      if (!live) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({
        access_token: await token(),
        expires_in: 60,
        ...(form.get("grant_type") === "authorization_code" ? { refresh_token: "refresh-1" } : {}),
      });
    }
    return Response.json({ keys: [jwk] });
  };
  return { fetch, token, revoked };
}

type Service = Awaited<ReturnType<typeof service>>;

const site = (auth: Service, options: WebAuthOptions = {}) =>
  createWebAuth({
    issuer: ISSUER,
    clientId: CLIENT,
    secretKey: "sk_test",
    protect: ["/dashboard"],
    fetch: auth.fetch as typeof fetch,
    ...options,
  });

/** One browser's cookies for one host. */
class Jar {
  cookies = new Map<string, string>();

  store(response: Response | string[]) {
    const lines = Array.isArray(response) ? response : response.headers.getSetCookie();
    for (const line of lines) {
      const [pair = "", ...attributes] = line.split(";").map((part) => part.trim());
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      if (attributes.some((a) => a.toLowerCase() === "max-age=0")) this.cookies.delete(name);
      else this.cookies.set(name, decodeURIComponent(pair.slice(at + 1)));
    }
  }

  request(path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    const cookie = [...this.cookies]
      .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
      .join("; ");
    return new Request(`${ORIGIN}${path}`, {
      method: init.method,
      headers: { host: new URL(ORIGIN).host, ...(cookie ? { cookie } : {}), ...init.headers },
    });
  }
}

async function signIn(auth: ReturnType<typeof site>, jar: Jar) {
  const started = await auth.handle(jar.request("/api/auth/sign-in?return_to=/dashboard"));
  jar.store(started);
  const to = new URL(started.headers.get("location") ?? "");
  expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback`);
  const done = await auth.handle(
    jar.request(`/api/auth/callback?code=c1&state=${to.searchParams.get("state")}`),
  );
  jar.store(done);
  expect(done.headers.get("location")).toBe(`${ORIGIN}/dashboard`);
  return done;
}

describe("web helper", () => {
  test("tells this site's own pages who is signed in, with a token", async () => {
    const service_ = await service();
    const auth = site(service_);
    const jar = new Jar();
    const read = async (path: string, headers: Record<string, string> = {}) => {
      const response = await auth.handle(jar.request(path, { headers }));
      return { response, body: response.ok ? await response.json() : null };
    };

    expect((await read("/api/auth/session")).body).toEqual({ signedIn: false });
    await signIn(auth, jar);

    const { response, body } = await read("/api/auth/session", { "sec-fetch-site": "same-origin" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(body).toMatchObject({ signedIn: true, userId: "user_1", sessionId: "sess_1" });
    expect(typeof body.token).toBe("string");
    expect(body.user).toEqual({
      id: "user_1",
      email: "pat@example.com",
      emailVerified: true,
      username: null,
      name: "Pat",
      imageUrl: "https://example.com/pat.png",
    });
    // Just a fresh token, without asking Auth for the profile.
    expect((await read("/api/auth/session?profile=0")).body.user).toBeUndefined();

    // An expired token is refreshed on the way, and the browser gets the cookie.
    jar.cookies.set("mv_at", await service_.token(-5));
    const refreshed = await read("/api/auth/session?profile=0");
    expect(refreshed.body.expiresAt).toBeGreaterThan(Date.now() / 1000);
    expect(refreshed.response.headers.getSetCookie().join()).toContain("mv_at=");

    // Other sites can't read it.
    expect(
      (await read("/api/auth/session", { "sec-fetch-site": "cross-site" })).response.status,
    ).toBe(403);
  });

  test("signs in, knows who it is, and signs out", async () => {
    const service_ = await service();
    const auth = site(service_);
    const jar = new Jar();

    expect((await auth.session(jar.request("/dashboard"))).state).toBeNull();
    const done = await signIn(auth, jar);
    expect(done.headers.getSetCookie().join()).toContain("HttpOnly");
    expect([...jar.cookies.keys()].sort()).toEqual(["mv_at", "mv_rt"]);

    const session = await auth.session(jar.request("/dashboard"));
    expect(session.state?.userId).toBe("user_1");
    expect(session.cookies).toEqual([]);

    const out = await auth.handle(
      jar.request("/api/auth/sign-out", { method: "POST", headers: { origin: ORIGIN } }),
    );
    expect(out.status).toBe(303);
    jar.store(out);
    expect(service_.revoked).toEqual(["refresh-1"]);
    expect(jar.cookies.size).toBe(0);
  });

  test("refreshes an expired token and hands back the new cookies", async () => {
    const service_ = await service();
    const auth = site(service_);
    const jar = new Jar();
    await signIn(auth, jar);
    jar.cookies.set("mv_at", await service_.token(-5));

    const session = await auth.session(jar.request("/dashboard"));
    expect(session.state?.userId).toBe("user_1");
    expect(session.cookies.join()).toMatch(/^mv_at=/);
    // A fresh token passed along this request is used as it is.
    const fresh = await auth.session(jar.request("/dashboard"), session.state?.token);
    expect(fresh.state?.userId).toBe("user_1");
    expect(fresh.cookies).toEqual([]);
  });

  test("clears the cookies when the session ended elsewhere", async () => {
    const service_ = await service();
    const auth = site(service_);
    const jar = new Jar();
    await signIn(auth, jar);
    await service_.fetch(`${ISSUER}/oauth/revoke`, { body: "token=refresh-1" });
    jar.cookies.set("mv_at", await service_.token(-5));

    const session = await auth.session(jar.request("/dashboard"));
    expect(session.state).toBeNull();
    jar.store(session.cookies);
    expect(jar.cookies.size).toBe(0);
  });

  test("guards only what it was told to, and keeps return paths on this site", async () => {
    const auth = site(await service());
    expect(auth.isProtected("/dashboard")).toBe(true);
    expect(auth.isProtected("/dashboard/settings")).toBe(true);
    expect(auth.isProtected("/dashboards")).toBe(false);
    expect(auth.signInUrl(new Jar().request("/"), "//evil.example")).toBe(
      `${ORIGIN}/api/auth/sign-in?return_to=%2F`,
    );
  });

  test("refuses a sign-out from another site and a callback it didn't start", async () => {
    const auth = site(await service());
    const jar = new Jar();
    const out = await auth.handle(
      jar.request("/api/auth/sign-out", {
        method: "POST",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(out.status).toBe(403);
    const forged = await auth.handle(jar.request("/api/auth/callback?code=c1&state=again.x"));
    expect(forged.headers.get("location")).toBe(`${ORIGIN}/?auth_error=invalid_state`);
  });
});
