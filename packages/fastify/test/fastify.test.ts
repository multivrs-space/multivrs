import { test } from "bun:test";
import Fastify from "fastify";
import { settings, visit } from "../../auth/test/site";
import { getAuth, multivrsAuth } from "../src";

test("guards, signs in, refreshes and signs out", () =>
  visit(async (service) => {
    const app = Fastify();
    const auth = multivrsAuth({ ...settings, fetch: service.fetch });
    await app.register(auth.plugin);
    app.get("/dashboard", (request) => `Signed in as ${request.auth?.userId}`);
    app.get("/", async (request) => (getAuth(request) ? "in" : "out"));
    return async (request) => {
      const { pathname, search } = new URL(request.url);
      const answer = await app.inject({
        headers: { ...Object.fromEntries(request.headers), host: "localhost:3000" },
        method: request.method as "GET",
        payload: request.body ? await request.text() : undefined,
        url: `${pathname}${search}`,
      });
      const headers = new Headers();
      for (const [name, value] of Object.entries(answer.headers)) {
        for (const one of [value].flat()) headers.append(name, String(one));
      }
      return new Response(answer.body, { headers, status: answer.statusCode });
    };
  }));
