import { afterEach, describe, expect, test } from "bun:test";
import { dataAs } from "../src/data";
import { multivrsAuth } from "../src/server";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("@multivrs/nextjs", () => {
  test("gives the Next.js auth helpers", () => {
    const auth = multivrsAuth({ issuer: "https://acme.auth.example.test", clientId: "app_test" });
    expect(typeof auth.handlers.GET).toBe("function");
    expect(typeof auth.handlers.POST).toBe("function");
    expect(typeof auth.proxy).toBe("function");
    expect(typeof auth.auth).toBe("function");
    expect(auth.paths.signIn).toBe("/api/auth/sign-in");
  });

  test("dataAs sends the signed-in person's token, and none when signed out", async () => {
    const seen: (string | null)[] = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization"));
      return Response.json([]);
    }) as typeof fetch;
    const options = { url: "https://db.example.test", key: "pk_test" };
    await dataAs({ token: "token-1" }, options).table("notes").rows();
    await dataAs(null, options).table("notes").rows();
    expect(seen[0]).toBe("Bearer token-1");
    expect(seen[1]).not.toBe("Bearer token-1");
  });
});
