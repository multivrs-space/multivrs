/**
 * Files through the app's own service and the storage package, with a
 * stand-in store that checks each signed address as the real one would.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { createStorage } from "../../packages/storage/src/index";
import { enabled } from "./env";

const SECRET = "store-secret";
const run = crypto.randomUUID().slice(0, 8);
let prisma: typeof import("../../apps/web/src/lib/prisma").prisma;
let files: typeof import("../../apps/web/src/lib/services/file-storage.service");
let keys: typeof import("../../apps/web/src/lib/services/project-key.service");
let held: typeof import("../../apps/web/src/lib/services/account-held-usage.service");
let store: ReturnType<typeof Bun.serve>;
let app: ReturnType<typeof Bun.serve>;
let userId: string;
let projectId: string;
let key: string;
const objects = new Map<string, { body: Uint8Array; type: string }>();

/** Whether an address was signed for exactly this request (AWS Signature v4). */
function signed(request: Request, url: URL): boolean {
  const query = url.searchParams;
  const names = (query.get("X-Amz-SignedHeaders") ?? "").split(";");
  const signature = query.get("X-Amz-Signature");
  const others = [...query].filter(([name]) => name !== "X-Amz-Signature").sort();
  const encode = (text: string) =>
    encodeURIComponent(text).replace(
      /[!'()*]/g,
      (one) => `%${one.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  const canonical = [
    request.method,
    url.pathname,
    others
      .map(([name, value]) => `${encode(name)}=${encode(value)}`)
      .sort()
      .join("&"),
    ...names.map((name) => `${name}:${request.headers.get(name)}`),
    "",
    names.join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const [, ...scope] = (query.get("X-Amz-Credential") ?? "").split("/");
  const text = [
    "AWS4-HMAC-SHA256",
    query.get("X-Amz-Date"),
    scope.join("/"),
    createHash("sha256").update(canonical).digest("hex"),
  ].join("\n");
  const signing = scope.reduce<Buffer | string>(
    (last, part) => createHmac("sha256", last).update(part).digest(),
    `AWS4${SECRET}`,
  );
  return createHmac("sha256", signing).update(text).digest("hex") === signature;
}

beforeAll(async () => {
  if (!enabled) return;
  store = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const name = decodeURIComponent(url.pathname);
      if (request.method === "PUT" || (request.method === "GET" && url.search)) {
        if (!signed(request, url)) return new Response("SignatureDoesNotMatch", { status: 403 });
      }
      if (request.method === "PUT") {
        const type = request.headers.get("content-type") ?? "";
        objects.set(name, { body: await request.bytes(), type });
        return new Response(null, { headers: { etag: '"e"' } });
      }
      if (request.method === "POST") {
        for (const [, one] of (await request.text()).matchAll(/<Key>(.*?)<\/Key>/g)) {
          objects.delete(`${name.replace(/\/$/, "")}/${one}`);
        }
        return new Response("<DeleteResult/>", { headers: { "content-type": "application/xml" } });
      }
      const object = objects.get(name);
      if (!object) return new Response(null, { status: 404 });
      return new Response(object.body, { headers: { "content-type": object.type, etag: '"e"' } });
    },
  });
  Object.assign(process.env, {
    R2_ACCESS_KEY_ID: "store-key",
    R2_CONTENT_BUCKET_NAME: "content",
    R2_ENDPOINT: store.url.origin,
    R2_SECRET_ACCESS_KEY: SECRET,
  });
  ({ prisma } = await import("../../apps/web/src/lib/prisma"));
  files = await import("../../apps/web/src/lib/services/file-storage.service");
  keys = await import("../../apps/web/src/lib/services/project-key.service");
  held = await import("../../apps/web/src/lib/services/account-held-usage.service");
  const list = await import("../../apps/web/src/app/api/v1/storage/files/route");
  const complete = await import("../../apps/web/src/app/api/v1/storage/files/complete/route");
  const link = await import("../../apps/web/src/app/api/v1/storage/files/url/route");
  const username = `files-${run}`;
  const user = await prisma.user.create({
    data: { email: `${username}@example.test`, name: username, username },
  });
  userId = user.id;
  const project = await prisma.project.create({
    data: { name: "Site", slug: `files-${run}`, ownerId: userId },
  });
  projectId = project.id;
  ({ key } = await keys.createProjectKey(userId, projectId, "Server"));
  app = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { NextRequest } = await import("../../apps/web/node_modules/next/server");
      const { pathname } = new URL(request.url);
      const next = new NextRequest(request);
      if (pathname.endsWith("/complete")) return complete.POST(next);
      if (pathname.endsWith("/url")) return link.POST(next);
      const method = request.method as "DELETE" | "GET" | "POST";
      return list[method](next);
    },
  });
});

afterAll(async () => {
  if (!enabled) return;
  store?.stop(true);
  app?.stop(true);
  await prisma.user.delete({ where: { id: userId } });
});

describe.if(enabled)("files", () => {
  const storage = () => createStorage({ apiUrl: app.url.origin, projectKey: key });

  test("a server saves, lists, links and deletes", async () => {
    const saved = await storage().put("photos/a cat.txt", "méow", {
      contentType: "text/plain",
      visibility: "private",
    });
    expect(saved).toMatchObject({ pathname: "photos/a cat.txt", size: 5, visibility: "private" });
    await storage().put("photos/dog.txt", "woof");
    await storage().put("notes.txt", "hi");
    const page = await storage().list({ limit: 1, prefix: "photos/" });
    expect(page.files.map((file) => file.pathname)).toEqual(["photos/a cat.txt"]);
    const next = await storage().list({ cursor: page.cursor ?? "", prefix: "photos/" });
    expect(next).toMatchObject({ cursor: null, files: [{ pathname: "photos/dog.txt" }] });

    const { expiresAt, url } = await storage().url("photos/a cat.txt", { expiresIn: 60 });
    expect(expiresAt).not.toBeNull();
    expect(await (await fetch(url)).text()).toBe("méow");

    await expect(storage().put("notes.txt", "again")).rejects.toThrow("already exists");
    await storage().put("notes.txt", "again", { overwrite: true });
    expect(await storage().delete(["notes.txt", "not-there.txt"])).toBe(1);
    expect(objects.size).toBe(2);
    await expect(storage().put("../secrets", "x")).rejects.toThrow("path");
  });

  test("only the file that was announced is let in", async () => {
    const actor = { ownerId: userId, projectId };
    const input = {
      contentType: "image/png",
      overwrite: false,
      pathname: "small.png",
      size: 3,
      visibility: "public",
    } as const;
    const { headers, uploadUrl } = await files.prepareUpload(actor, input);
    const send = (body: string, type = "image/png") =>
      fetch(uploadUrl, { body, headers: { ...headers, "content-type": type }, method: "PUT" });
    expect((await send("far too long")).status).toBe(403);
    expect((await send("<b>", "text/html")).status).toBe(403);
    await expect(files.completeUpload(actor, "small.png")).rejects.toThrow("hasn't arrived");
    expect((await send("abc")).status).toBe(200);
    expect((await files.completeUpload(actor, "small.png")).size).toBe(3);
  });

  test("a browser uploads through the app's own route", async () => {
    const route = storage().handleUpload(({ pathname, size }) => {
      if (size > 100) throw new Error("Too big for us");
      return { pathname: `users/ada/${pathname}`, visibility: "private" };
    });
    const post = async (body: unknown) => {
      const request = new Request("http://app.test/upload", {
        body: JSON.stringify(body),
        method: "POST",
      });
      const response = await route(request);
      return { status: response.status, ...((await response.json()) as Record<string, unknown>) };
    };
    const big = { contentType: "text/plain", pathname: "a.txt", size: 101 };
    expect(await post(big)).toEqual({ error: "Too big for us", status: 403 });
    const ready = (await post({ contentType: "text/plain", pathname: "a.txt", size: 2 })) as {
      headers: Record<string, string>;
      ticket: string;
      uploadUrl: string;
    };
    await fetch(ready.uploadUrl, { body: "hi", headers: ready.headers, method: "PUT" });
    const done = await post({ ticket: ready.ticket });
    expect(done).toMatchObject({ pathname: "users/ada/a.txt", size: 2, status: 200 });
    expect((await post({ ticket: "made.up" })).status).toBe(403);
  });

  test("stops at the plan's limit, and settles uploads nobody finished", async () => {
    const actor = { ownerId: userId, projectId };
    const GB = 1024 ** 3;
    const base = { contentType: "a/b", overwrite: false, visibility: "public" } as const;
    await files.prepareUpload(actor, { ...base, pathname: "big", size: GB - 1000 });
    await expect(
      files.prepareUpload(actor, { ...base, pathname: "more", size: 1000 }),
    ).rejects.toThrow("doesn't fit");
    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    expect(await files.settleUploads(later)).toBe(1);
    await files.prepareUpload(actor, { ...base, pathname: "more", size: 1000 });
  });

  test("files past the plan are billed by the hour once that's agreed", async () => {
    const subscription = await prisma.billingSubscription.create({
      data: {
        overagesEnabled: true,
        planKey: "pro",
        status: "active",
        stripeCustomerId: `cus_f${run}`,
        stripePriceId: "price_pro",
        stripeProductId: "prod_pro",
        stripeSubscriptionId: `sub_f${run}`,
        userId,
      },
    });
    const size = 102 * 1024 ** 3;
    await prisma.projectBlob.create({
      data: {
        contentType: "a/b",
        pathname: "huge",
        projectId,
        size,
        status: "ready",
        storageKey: `blobs/${projectId}/huge`,
      },
    });
    const now = new Date();
    expect(await held.billHeldUsage(now)).toEqual({ failed: [] });
    await held.billHeldUsage(now);
    const events = await prisma.usageEvent.findMany({
      where: { metric: "blob_extra_storage_mb_hours", userId },
    });
    expect(events).toHaveLength(1);
    // 2 GB past the 100 included, and a little for the small files.
    expect(Number(events[0]?.quantity)).toBe(2049);
    await prisma.billingSubscription.delete({ where: { id: subscription.id } });
  });

  test("a deleted key stops working", async () => {
    const [shown] = await keys.listProjectKeys(userId, projectId);
    expect(shown?.hint).toBe(`sk_proj_…${key.slice(-4)}`);
    expect(JSON.stringify(shown)).not.toContain(key);
    await keys.deleteProjectKey(userId, projectId, shown?.id ?? "");
    await expect(storage().list()).rejects.toThrow("isn't valid");
  });
});
