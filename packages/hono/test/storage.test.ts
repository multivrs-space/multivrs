import { expect, test } from "bun:test";
import { createStorage as core } from "@multivrs/storage";
import { Hono } from "hono";
import { createStorage } from "../src/storage";

const settings = { apiUrl: "http://127.0.0.1:1", projectKey: "k" };
const asked = { contentType: "image/png", pathname: "a.png", size: 5 };
const post = () =>
  new Request("http://localhost/api/upload", { body: JSON.stringify(asked), method: "POST" });

test("answers an upload", async () => {
  const app = new Hono();
  app.post(
    "/api/upload",
    createStorage(settings).handleUpload(({ size }, c) => {
      throw new Error(`${size} at ${c.req.path}`);
    }),
  );
  expect(await (await app.request(post())).json()).toEqual({ error: "5 at /api/upload" });
});

test("takes what a framework gives its routes, with the body read or not", async () => {
  const answer = core(settings).handleUpload(
    ({ size }, { locals }: { request: Request; body?: unknown; locals: string }) => {
      throw new Error(`${size} ${locals}`);
    },
  );
  const read = post();
  await read.text();
  for (const from of [
    { request: post() },
    { body: asked, request: read },
    { body: JSON.stringify(asked), request: read },
  ]) {
    expect(await (await answer({ ...from, locals: "ada" })).json()).toEqual({ error: "5 ada" });
  }
});
