import { expect, test } from "bun:test";
import express from "express";
import { createStorage } from "../src/storage";

const storage = createStorage({ apiUrl: "http://127.0.0.1:1", projectKey: "k" });
const refuse = storage.handleUpload(({ contentType, size }, req) => {
  throw new Error(`${contentType} of ${size} at ${req.path}`);
});

for (const parser of [true, false]) {
  test(`answers an upload ${parser ? "after" : "without"} express.json()`, async () => {
    const app = express();
    if (parser) app.use(express.json());
    app.post("/api/upload", refuse);
    const server = app.listen(0);
    const { port } = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${port}/api/upload`, {
      body: JSON.stringify({ contentType: "image/png", pathname: "a.png", size: 5 }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    server.close();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "image/png of 5 at /api/upload" });
  });
}
