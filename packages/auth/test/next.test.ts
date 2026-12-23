import { afterEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { base64UrlEncode } from "../src/jwt";
import { multivrsAuth, type NextAuthOptions } from "../src/next";

const ISSUER = "https://acme.auth.example.test";
const CLIENT = "app_test";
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

const site = (auth: Service, options: NextAuthOptions = {}) =>
  multivrsAuth({
    issuer: ISSUER,
    clientId: CLIENT,
    signInUrl: "hosted",
    secretKey: "sk_test",
    protect: ["/dashboard"],
    fetch: auth.fetch,
    ...options,
  });

/** A browser's cookie jar: follows Domain, as browsers do. */
class Jar {
  private cookies: { name: string; value: string; domain: string; hostOnly: boolean }[] = [];

  store(url: string, response: Response) {
    const host = new URL(url).hostname;
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split(";").map((part) => part.trim());
      const attribute = (name: string) =>
        attributes.find((a) => a.toLowerCase().startsWith(`${name}=`))?.slice(name.length + 1);
      const split = pair.indexOf("=");
      const name = pair.slice(0, split);
      const wanted = attribute("domain")?.replace(/^\./, "");
      if (wanted && host !== wanted && !host.endsWith(`.${wanted}`)) continue;
      const domain = wanted ?? host;
      const hostOnly = !wanted;
      this.cookies = this.cookies.filter(
        (c) => !(c.name === name && c.domain === domain && c.hostOnly === hostOnly),
      );
      const expires = attribute("expires");
      const gone =
        attribute("max-age") === "0" || (expires && new Date(expires).getTime() <= Date.now());
      if (!gone)
        this.cookies.push({
          name,
          value: decodeURIComponent(pair.slice(split + 1)),
          domain,
          hostOnly,
        });
    }
  }

  request(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    const host = new URL(url).hostname;
    const cookie = this.cookies
      .filter((c) => (c.hostOnly ? c.domain === host : `.${host}`.endsWith(`.${c.domain}`)))
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    return new NextRequest(url, {
      method: init.method,
      headers: { host: new URL(url).host, ...(cookie ? { cookie } : {}), ...init.headers },
    });
  }

  names() {
    return this.cookies.map((c) => c.name).sort();
  }
}

async function signIn(auth: ReturnType<typeof site>, jar: Jar, origin: string) {
  const start = `${origin}/api/auth/sign-in?return_to=/dashboard`;
  const started = await auth.handlers.GET(jar.request(start));
  jar.store(start, started);
  const state = new URL(started.headers.get("location") ?? "").searchParams.get("state");
  const back = `${origin}/api/auth/callback?code=c1&state=${state}`;
  const done = await auth.handlers.GET(jar.request(back));
  jar.store(back, done);
  expect(done.headers.get("location")).toBe(`${origin}/dashboard`);
  return done;
}

const signedIn = async (auth: ReturnType<typeof site>, jar: Jar, url: string) => {
  const response = await auth.proxy(jar.request(url));
  jar.store(url, response);
  return !response.headers.has("location");
};

afterEach(() => {
  delete process.env.MULTIVRS_AUTH_COOKIE_DOMAIN;
});

describe("one login across subdomains", () => {
  test("signing in on one site signs in the others, and signing out ends them all", async () => {
    const service_ = await service();
    const app = site(service_, { cookieDomain: "example.com" });
    const www = site(service_, { cookieDomain: ".Example.com" });
    const jar = new Jar();

    expect(await signedIn(www, jar, "https://www.example.com/dashboard")).toBe(false);
    const done = await signIn(app, jar, "https://app.example.com");
    expect(done.headers.getSetCookie().filter((c) => /Domain=example\.com/i.test(c))).toHaveLength(
      2,
    );
    expect(await signedIn(www, jar, "https://www.example.com/dashboard")).toBe(true);
    expect(await signedIn(www, jar, "https://example.com/dashboard")).toBe(true);
    expect(await signedIn(www, jar, "https://notexample.com/dashboard")).toBe(false);

    const out = "https://www.example.com/api/auth/sign-out";
    jar.store(
      out,
      await www.handlers.POST(
        jar.request(out, { method: "POST", headers: { origin: "https://www.example.com" } }),
      ),
    );
    expect(service_.revoked).toEqual(["refresh-1"]);
    expect(jar.names()).toEqual([]);
    expect(await signedIn(app, jar, "https://app.example.com/dashboard")).toBe(false);
  });

  test("an expired token refreshed on one site is fresh on the others", async () => {
    const service_ = await service();
    const www = site(service_, { cookieDomain: "example.com" });
    const jar = new Jar();
    await signIn(www, jar, "https://app.example.com");
    const stale = new Response(null, {
      headers: { "set-cookie": `mv_at_shared=${await service_.token(-5)}; Domain=example.com` },
    });
    jar.store("https://app.example.com", stale);
    const url = "https://www.example.com/dashboard";
    const response = await www.proxy(jar.request(url));
    expect(response.headers.has("location")).toBe(false);
    expect(response.headers.getSetCookie().join()).toMatch(/mv_at_shared=.*Domain=example\.com/i);
  });

  test("stays on one host by default, and on hosts outside the domain", async () => {
    const service_ = await service();
    const plain = site(service_);
    const jar = new Jar();
    const done = await signIn(plain, jar, "https://app.example.com");
    expect(done.headers.getSetCookie().join()).not.toMatch(/domain=/i);
    expect(await signedIn(plain, jar, "https://www.example.com/dashboard")).toBe(false);

    process.env.MULTIVRS_AUTH_COOKIE_DOMAIN = "example.com";
    const shared = site(service_);
    const local = new Jar();
    const here = await signIn(shared, local, "http://localhost:3000");
    expect(here.headers.getSetCookie().join()).not.toMatch(/domain=/i);
    expect(await signedIn(shared, local, "http://localhost:3000/dashboard")).toBe(true);
  });

  test("an old one-site login doesn't get in the way once sharing is on", async () => {
    const service_ = await service();
    const jar = new Jar();
    await signIn(site(service_), jar, "https://app.example.com");
    const shared = site(service_, { cookieDomain: "example.com" });
    expect(await signedIn(shared, jar, "https://app.example.com/dashboard")).toBe(false);
    await signIn(shared, jar, "https://app.example.com");
    expect(await signedIn(shared, jar, "https://www.example.com/dashboard")).toBe(true);
  });

  test("uses the address in the browser, not the server's own", async () => {
    const service_ = await service();
    const auth = site(service_, { cookieDomain: "example.com" });
    // Behind a proxy Next sees its own address; the headers carry the real one.
    const behindProxy = (path: string, method = "GET", extra: Record<string, string> = {}) =>
      new NextRequest(`http://localhost:3000${path}`, {
        method,
        headers: {
          host: "localhost:3000",
          "x-forwarded-host": "app.example.com",
          "x-forwarded-proto": "https",
          ...extra,
        },
      });
    const started = await auth.handlers.GET(behindProxy("/api/auth/sign-in"));
    const to = new URL(started.headers.get("location") ?? "");
    expect(to.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/auth/callback");
    expect(started.headers.getSetCookie().join()).toContain("Secure");
    const guarded = await auth.proxy(behindProxy("/dashboard"));
    expect(guarded.headers.get("location")).toStartWith("https://app.example.com/api/auth/sign-in");
    const out = (origin: string) =>
      auth.handlers.POST(behindProxy("/api/auth/sign-out", "POST", { origin }));
    expect((await out("https://app.example.com")).headers.get("location")).toBe(
      "https://app.example.com/",
    );
    expect((await out("https://evil.example")).status).toBe(403);
  });

  test("refuses a domain other people share, or one that isn't a domain", async () => {
    const service_ = await service();
    for (const cookieDomain of ["multivrs.app", ".multivrs.app", "com", "https://example.com"]) {
      const auth = site(service_, { cookieDomain });
      await expect(
        auth.proxy(new Jar().request("https://shop.multivrs.app/dashboard")),
      ).rejects.toThrow("cookieDomain");
    }
  });
});

describe("a sign-in finished in another browser", () => {
  test("starts over once, without trusting the code it was handed", async () => {
    const auth = site(await service());
    const phone = new Jar();
    const origin = "https://app.example.com";
    const handed = `${origin}/api/auth/callback?code=c1&state=from-the-laptop`;
    const restart = await auth.handlers.GET(phone.request(handed));
    expect(restart.headers.get("location")).toBe(`${origin}/api/auth/sign-in?again=1`);
    expect(restart.headers.getSetCookie()).toEqual([]);

    const started = await auth.handlers.GET(phone.request(`${origin}/api/auth/sign-in?again=1`));
    phone.store(origin, started);
    const state = new URL(started.headers.get("location") ?? "").searchParams.get("state");
    const back = `${origin}/api/auth/callback?code=c2&state=${state}`;
    const done = await auth.handlers.GET(phone.request(back));
    expect(done.headers.get("location")).toBe(`${origin}/`);

    // A browser that keeps no cookies stops here instead of going round.
    const stuck = await auth.handlers.GET(new Jar().request(back));
    expect(stuck.headers.get("location")).toBe(`${origin}/?auth_error=invalid_state`);
  });
});
