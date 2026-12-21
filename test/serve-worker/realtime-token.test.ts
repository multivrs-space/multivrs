import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { allows, verifyRealtimeToken } from "../../apps/serve-worker/src/realtime-token";

const claims = {
  project: "7b0f2f9e-3a55-4c1c-9a52-0f4f0a3d2c11",
  user: "Zoë",
  listen: ["room:*"],
  send: [],
  expires: Math.floor(Date.now() / 1000) + 60,
  connections: 200,
};

// As the dashboard signs them.
function sign(body: unknown, secret = "secret"): string {
  const text = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${text}.${createHmac("sha256", secret).update(text).digest("base64url")}`;
}

describe("realtime passes", () => {
  test("reads a pass the dashboard signed", async () => {
    expect(await verifyRealtimeToken(sign(claims), "secret")).toEqual(claims);
  });

  test("refuses one signed with another secret, changed, or run out", async () => {
    const pass = sign(claims);
    const [, signature] = pass.split(".");
    const changed = Buffer.from(JSON.stringify({ ...claims, send: ["*"] })).toString("base64url");
    expect(await verifyRealtimeToken(sign(claims, "other"), "secret")).toBeNull();
    expect(await verifyRealtimeToken(`${changed}.${signature}`, "secret")).toBeNull();
    expect(await verifyRealtimeToken(sign({ ...claims, expires: 1 }), "secret")).toBeNull();
    expect(await verifyRealtimeToken("", "secret")).toBeNull();
  });

  test("matches channels exactly, or by what they start with", () => {
    expect(allows(["room:*"], "room:1")).toBe(true);
    expect(allows(["room:1"], "room:12")).toBe(false);
    expect(allows(["*"], "anything")).toBe(true);
    expect(allows([], "room:1")).toBe(false);
  });
});
