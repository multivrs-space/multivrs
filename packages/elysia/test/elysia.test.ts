import { test } from "bun:test";
import { Elysia } from "elysia";
import { settings, visit } from "../../auth/test/site";
import { multivrsAuth } from "../src";

test("guards, signs in, refreshes and signs out", () =>
  visit((service) => {
    const auth = multivrsAuth({ ...settings, fetch: service.fetch });
    const app = new Elysia()
      .use(auth.plugin)
      .get("/dashboard", ({ auth }) => `Signed in as ${auth?.userId}`)
      .get("/", ({ auth }) => (auth ? "in" : "out"));
    return (request) => app.handle(request);
  }));
