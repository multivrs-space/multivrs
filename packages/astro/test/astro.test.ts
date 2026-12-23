import { expect, test } from "bun:test";
import type { APIContext } from "astro";
import { settings, visit } from "../../auth/test/site";
import { getAuth, multivrsAuth } from "../src/server";

test("guards, signs in, refreshes and signs out", () =>
  visit((service) => {
    const auth = multivrsAuth({ ...settings, fetch: service.fetch });
    return (request) => {
      const context = { isPrerendered: false, locals: {}, request } as unknown as APIContext;
      const page = async () => {
        const session = getAuth(context);
        const { pathname } = new URL(request.url);
        if (pathname === "/dashboard") return new Response(`Signed in as ${session?.userId}`);
        return new Response(session ? "in" : "out");
      };
      return auth.onRequest(context, page) as Promise<Response>;
    };
  }));

test("a page made while building asks nobody", async () => {
  const auth = multivrsAuth({ ...settings, fetch: () => Promise.reject(new Error("asked")) });
  const request = new Request("http://localhost/dashboard");
  const context = { isPrerendered: true, locals: {}, request } as unknown as APIContext;
  const page = await auth.onRequest(context, async () => new Response("same for all"));
  expect(await (page as Response).text()).toBe("same for all");
});
