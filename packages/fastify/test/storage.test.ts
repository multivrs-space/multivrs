import { expect, test } from "bun:test";
import Fastify from "fastify";
import { createStorage } from "../src/storage";

test("answers an upload", async () => {
  const storage = createStorage({ apiUrl: "http://127.0.0.1:1", projectKey: "k" });
  const app = Fastify();
  app.post(
    "/api/upload",
    storage.handleUpload(({ contentType, size }, request) => {
      throw new Error(`${contentType} of ${size} at ${request.url}`);
    }),
  );
  const answer = await app.inject({
    method: "POST",
    payload: { contentType: "image/png", pathname: "a.png", size: 5 },
    url: "/api/upload",
  });
  expect(answer.statusCode).toBe(403);
  expect(answer.json<unknown>()).toEqual({ error: "image/png of 5 at /api/upload" });
});
