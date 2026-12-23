import { describe, expect, test } from "bun:test";
import { resolveRequest, selectAssetVariant } from "../../apps/serve-worker/src/resolve";
import type { ArtifactManifest } from "../../apps/serve-worker/src/types";

const manifest: ArtifactManifest = {
  hash: "a".repeat(64),
  files: [
    { path: "index.html", hash: "b".repeat(64), size: 10 },
    { path: "assets/app.js", hash: "c".repeat(64), size: 10 },
  ],
  output: {
    functions: [{ name: "render", entrypoint: "server", runtime: "node" }],
    routes: [
      { src: "^/api/(.*)$", target: { type: "function", function: "render" } },
      { src: "/(.*)", target: { type: "static" } },
    ],
  },
};

describe("serve worker resolver", () => {
  test("serves immutable artifact files", () => {
    expect(resolveRequest(manifest, "/assets/app.js")).toMatchObject({
      type: "static",
      file: { path: "assets/app.js" },
    });
  });

  test("hands dynamic routes to compute", () => {
    expect(resolveRequest(manifest, "/api/users")).toMatchObject({
      type: "function",
      function: { name: "render" },
    });
  });

  test("falls back to the static entrypoint", () => {
    expect(resolveRequest(manifest, "/dashboard")).toMatchObject({
      type: "static",
      file: { path: "index.html" },
    });
  });

  test("never hands out the server's own code", () => {
    const file = (path: string) => ({ path, hash: "d".repeat(64), size: 10 });
    const app = (entrypoint: string, staticDir: string, files: string[]): ArtifactManifest => ({
      hash: "e".repeat(64),
      files: files.map(file),
      output: {
        functions: [{ name: "server", entrypoint, runtime: "bun" }],
        routes: [{ src: "/(.*)", target: { type: "function", function: "server" } }],
        staticDir,
      },
    });
    const kindOf = (from: ArtifactManifest, path: string) => resolveRequest(from, path)?.type;
    const hono = app("server.js", ".", ["server.js", "logo.png", "app.js", ".env"]);
    expect(["/server.js", "/.env"].map((path) => kindOf(hono, path))).toEqual([
      "function",
      "function",
    ]);
    expect(["/logo.png", "/app.js"].map((path) => kindOf(hono, path))).toEqual([
      "static",
      "static",
    ]);
    const flask = app("app.py", ".", ["app.py", "vendor/flask/app.py", "vendor/flask/a.css"]);
    for (const path of ["/app.py", "/app", "/vendor/flask/app.py", "/vendor/flask/a.css"])
      expect(kindOf(flask, path)).toBe("function");
    expect(kindOf(app("server", ".", ["server"]), "/server")).toBe("function");
    // Its code is outside the folder that's served.
    expect(kindOf(app("server.js", "client", ["server.js", "client/a.map"]), "/a.map")).toBe(
      "static",
    );
  });

  test("selects generated media variants only for compatible clients", () => {
    const original = { path: "public/photo.jpg", hash: "photo", size: 10 };
    const variant = { path: "public/photo.jpg.webp", hash: "webp", size: 5 };
    const withVariant = { ...manifest, files: [...manifest.files, original, variant] };
    expect(selectAssetVariant(withVariant, original, "image/webp,image/*")).toBe(variant);
    expect(selectAssetVariant(withVariant, original, "image/jpeg")).toBe(original);
  });
});
