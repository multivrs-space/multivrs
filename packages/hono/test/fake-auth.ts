// A stand-in Auth service that issues real signed tokens.

export const ISSUER = "https://acme.auth.example.test";
export const CLIENT = "app_test";
const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export async function fakeAuth() {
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
  const revoked: string[] = [];
  const fetch = async (input: string, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body ?? ""));
    if (input.endsWith("/oauth/revoke")) {
      revoked.push(form.get("token") ?? "");
      return Response.json({});
    }
    if (input.endsWith("/oauth/userinfo"))
      return Response.json({ sub: "user_1", email: "pat@example.com", email_verified: true });
    if (input.endsWith("/oauth/token")) {
      return Response.json({
        access_token: await token(),
        expires_in: 60,
        ...(form.get("grant_type") === "authorization_code" ? { refresh_token: "refresh-1" } : {}),
      });
    }
    return Response.json({ keys: [jwk] });
  };
  return { fetch: fetch as typeof globalThis.fetch, token, revoked };
}

/** One browser's cookies. */
export class Jar {
  cookies = new Map<string, string>();

  store(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split(";").map((part) => part.trim());
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      if (attributes.some((a) => a.toLowerCase() === "max-age=0")) this.cookies.delete(name);
      else this.cookies.set(name, decodeURIComponent(pair.slice(at + 1)));
    }
  }

  header(): Record<string, string> {
    const cookie = [...this.cookies]
      .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
      .join("; ");
    return cookie ? { cookie } : {};
  }
}
