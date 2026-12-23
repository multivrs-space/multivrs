import { describe, expect, test } from "bun:test";
import { verifyHook, verifyLogs, verifyWebhook } from "../src";

const SECRET = `whsec_${btoa("a-secret-only-for-this-test-file")}`;

async function signed(body: string, at = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("a-secret-only-for-this-test-file"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`evt_1.${at}.${body}`),
  );
  return {
    "webhook-id": "evt_1",
    "webhook-timestamp": String(at),
    "webhook-signature": `v1,bm90IGl0 v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`,
  };
}

const BODY = JSON.stringify({ type: "user.deleted", timestamp: "now", data: { id: "user_1" } });

describe("verifyWebhook", () => {
  test("returns the event from a request, or from headers and a raw body", async () => {
    const headers = await signed(BODY);
    const request = new Request("https://a.co", { method: "POST", headers, body: BODY });
    const event = await verifyWebhook(request, { secret: SECRET });
    expect(event).toMatchObject({ id: "evt_1", type: "user.deleted", data: { id: "user_1" } });
    expect((await verifyWebhook({ headers, body: BODY }, { secret: SECRET })).id).toBe("evt_1");
  });

  test("refuses a changed body, another secret, an old request and an unsigned one", async () => {
    const headers = await signed(BODY);
    const code = (request: Parameters<typeof verifyWebhook>[0], secret = SECRET) =>
      verifyWebhook(request, { secret }).then(
        () => "accepted",
        (error) => error.code,
      );
    expect(await code({ headers, body: BODY.replace("user_1", "user_2") })).toBe("invalid_webhook");
    expect(await code({ headers, body: BODY }, `whsec_${btoa("other")}`)).toBe("invalid_webhook");
    expect(await code({ headers: await signed(BODY, 1_700_000_000), body: BODY })).toBe(
      "invalid_webhook",
    );
    expect(await code({ headers: {}, body: BODY })).toBe("invalid_webhook");
    expect(await code({ headers, body: BODY }, "")).toBe("config");
  });
});

describe("other signed requests", () => {
  test("hooks and logs are checked the same way", async () => {
    const asked = JSON.stringify({
      type: "before.sign_up",
      timestamp: "now",
      data: { email: "a@b.co" },
    });
    const hook = await verifyHook(
      { headers: await signed(asked), body: asked },
      { secret: SECRET },
    );
    expect(hook).toMatchObject({ id: "evt_1", type: "before.sign_up", data: { email: "a@b.co" } });
    const lines = JSON.stringify([{ id: 7, action: "session.created" }]);
    const headers = await signed(lines);
    expect((await verifyLogs({ headers, body: lines }, { secret: SECRET }))[0]?.id).toBe(7);
    await expect(verifyLogs({ headers, body: asked }, { secret: SECRET })).rejects.toThrow("match");
  });
});
