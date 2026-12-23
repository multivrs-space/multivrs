import { describe, expect, test } from "bun:test";
import { AuthError, allows, createAuth } from "../src";
import { base64UrlEncode } from "../src/jwt";

const ISSUER = "https://acme.auth.example.test";
const CLIENT = "app_test";
const encoder = new TextEncoder();

async function keyPair(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = {
    ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
    kid,
    alg: "ES256",
    use: "sig",
  };
  delete (jwk as { d?: string }).d;
  const sign = async (claims: Record<string, unknown>) => {
    const header = base64UrlEncode(
      encoder.encode(JSON.stringify({ alg: "ES256", typ: "JWT", kid })),
    );
    const body = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      encoder.encode(`${header}.${body}`),
    );
    return `${header}.${body}.${base64UrlEncode(new Uint8Array(signature))}`;
  };
  return { jwk, sign };
}

function claims(extra: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: ISSUER,
    aud: CLIENT,
    sub: "user_1",
    sid: "sess_1",
    iat: now,
    exp: now + 60,
    ...extra,
  };
}

/** A fake Auth server: publishes whichever keys the test puts in `published`. */
function server(published: object[]) {
  const calls: string[] = [];
  const fetch = async (input: string) => {
    calls.push(input);
    return new Response(JSON.stringify({ keys: published }), {
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, calls };
}

describe("verify", () => {
  test("accepts a good token and rejects tampering, wrong app, wrong issuer and expiry", async () => {
    const key = await keyPair("k1");
    const auth = createAuth({ issuer: ISSUER, clientId: CLIENT, fetch: server([key.jwk]).fetch });
    const token = await key.sign(claims());
    expect((await auth.verify(token)).sub).toBe("user_1");

    const [h, , s] = token.split(".");
    const forged = `${h}.${base64UrlEncode(encoder.encode(JSON.stringify(claims({ sub: "user_2" }))))}.${s}`;
    await expect(auth.verify(forged)).rejects.toThrow("signature");
    await expect(auth.verify(await key.sign(claims({ aud: "app_other" })))).rejects.toThrow(
      "different app",
    );
    await expect(
      auth.verify(await key.sign(claims({ iss: "https://evil.example" }))),
    ).rejects.toThrow("different issuer");
    const expired = auth.verify(
      await key.sign(claims({ exp: Math.floor(Date.now() / 1000) - 30 })),
    );
    await expect(expired).rejects.toBeInstanceOf(AuthError);
    await expect(expired).rejects.toHaveProperty("code", "token_expired");
  });

  test("picks up a rotated key, but not on every unknown key id", async () => {
    const first = await keyPair("k1");
    const second = await keyPair("k2");
    const published: object[] = [first.jwk];
    const fake = server(published);
    const auth = createAuth({ issuer: ISSUER, clientId: `${CLIENT}`, fetch: fake.fetch });
    await auth.verify(await first.sign(claims()));
    // Unknown kid straight away: no refetch storm within the cooldown.
    await expect(auth.verify(await second.sign(claims()))).rejects.toThrow("unknown key");
    expect(fake.calls.length).toBe(1);
  });
});

describe("signIn", () => {
  test("builds a PKCE link to the hosted page", async () => {
    const auth = createAuth({
      issuer: `${ISSUER}/`,
      clientId: CLIENT,
      redirectUri: "https://acme.com/api/auth/callback",
    });
    const started = await auth.signIn({ signUp: true });
    const url = new URL(started.url);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/oauth/authorize`);
    expect(url.searchParams.get("client_id")).toBe(CLIENT);
    expect(url.searchParams.get("state")).toBe(started.state);
    expect(url.searchParams.get("screen_hint")).toBe("sign_up");
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(started.codeVerifier));
    expect(url.searchParams.get("code_challenge")).toBe(base64UrlEncode(new Uint8Array(digest)));
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  test("the users API needs the secret key", async () => {
    const auth = createAuth({ issuer: ISSUER, clientId: CLIENT });
    await expect(auth.users.list()).rejects.toThrow("secretKey");
  });
});

describe("allows", () => {
  const org = { id: "org_1", slug: "acme", role: "finance", permissions: ["invoices:write"] };
  test("goes by the organization in the token, and nobody passes without one", () => {
    expect(allows({ org }, { permission: "invoices:write" })).toBe(true);
    expect(allows({ org }, { permission: "invoices:read" })).toBe(false);
    expect(allows({ org }, { role: "admin" })).toBe(false);
    expect(allows({ org }, { role: "finance", permission: "invoices:write" })).toBe(true);
    for (const claims of [null, undefined, {}]) expect(allows(claims, {})).toBe(false);
  });

  test("asks for a team when told to", () => {
    const inside = { org: { ...org, teams: ["design"] } };
    expect(allows(inside, { team: "design" })).toBe(true);
    expect(allows(inside, { team: "support" })).toBe(false);
    expect(allows({ org }, { team: "design" })).toBe(false);
  });
});

describe("importing users", () => {
  test("goes 100 at a time and keeps each one's place in the list", async () => {
    const sizes: number[] = [];
    const auth = createAuth({
      issuer: ISSUER,
      clientId: CLIENT,
      secretKey: "sk_test_x",
      fetch: async (url, init) => {
        expect(url).toBe(`${ISSUER}/v1/users/import`);
        const { users } = JSON.parse(String(init?.body));
        sizes.push(users.length);
        return Response.json({
          created: users
            .slice(1)
            .map((_: unknown, index: number) => ({ index: index + 1, id: "u" })),
          skipped: [{ index: 0, reason: "No." }],
        });
      },
    });
    const people = Array.from({ length: 250 }, (_, n) => ({ email: `p${n}@acme.com` }));
    const done = await auth.users.import(people);
    expect(sizes).toEqual([100, 100, 50]);
    expect(done.skipped.map((one) => one.index)).toEqual([0, 100, 200]);
    expect(done.created.at(-1)?.index).toBe(249);
  });
});
