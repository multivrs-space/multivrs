import { describe, expect, test } from "bun:test";
import { PREVIEW_COOKIE, previewToken } from "@multivrs/client/preview";
import { previewCapture } from "../../apps/serve-worker/src/preview-capture";
import type { Env } from "../../apps/serve-worker/src/types";

const SECRET = "test-secret";
const env = {
  RUNTIME_ORIGIN_SECRET: SECRET,
  ANALYTICS: {},
  USAGE_ANALYTICS: {},
} as unknown as Env;

const visit = (cookie?: string) =>
  new Request("https://site.example/", cookie ? { headers: { cookie } } : {});

describe("the screenshot browser's visits", () => {
  test("are recognised by the signed cookie, which never reaches the app", async () => {
    const token = await previewToken(SECRET, "dep_1");
    const preview = await previewCapture(
      visit(`theme=dark; ${PREVIEW_COOKIE}=${token}; cart=3`),
      env,
      "dep_1",
    );
    expect(preview?.request.headers.get("cookie")).toBe("theme=dark; cart=3");
    expect(preview?.env.ANALYTICS).toBeUndefined();
    expect(preview?.env.USAGE_ANALYTICS).toBeUndefined();
  });

  test("count as traffic when the cookie is missing or signed for another deployment", async () => {
    const other = await previewToken(SECRET, "dep_2");
    expect(await previewCapture(visit(), env, "dep_1")).toBeNull();
    expect(await previewCapture(visit(`${PREVIEW_COOKIE}=${other}`), env, "dep_1")).toBeNull();
  });
});
