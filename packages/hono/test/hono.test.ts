import { test } from "bun:test";
import { Hono } from "hono";
import { settings, visit } from "../../auth/test/site";
import { getAuth, multivrsAuth } from "../src";

test("guards, signs in, refreshes and signs out", () =>
  visit((service) => {
    const auth = multivrsAuth({ ...settings, fetch: service.fetch });
    const app = new Hono();
    app.use(auth.middleware);
    app.get("/dashboard", (c) => c.text(`Signed in as ${getAuth(c)?.userId}`));
    app.get("/", (c) => c.text(getAuth(c) ? "in" : "out"));
    return (request) => app.request(request);
  }));
