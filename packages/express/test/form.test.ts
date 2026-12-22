import { expect, test } from "bun:test";
import express from "express";
import { multivrsAuth } from "../src";

// The form's answers reach Auth whether or not the app parses JSON first.
for (const parsed of [false, true]) {
  test(`the app's own form works ${parsed ? "after express.json()" : "on its own"}`, async () => {
    let asked: unknown;
    const auth = multivrsAuth({
      issuer: "https://acme.auth.example.test",
      clientId: "app_test",
      secretKey: "sk_test_1",
      fetch: async (_url, init) => {
        asked = JSON.parse(String(init?.body));
        return Response.json({ status: "check_email", email: "pat@example.com" });
      },
    });
    const app = express();
    if (parsed) app.use(express.json());
    app.use(auth.middleware);
    const server = app.listen(0);
    try {
      const { port } = server.address() as { port: number };
      const response = await fetch(`http://localhost:${port}/api/auth/flow?step=code`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: `http://localhost:${port}` },
        body: JSON.stringify({ email: "pat@example.com" }),
      });
      expect(await response.json()).toEqual({ status: "check_email", email: "pat@example.com" });
      expect(asked).toEqual({ email: "pat@example.com" });
    } finally {
      server.close();
    }
  });
}
