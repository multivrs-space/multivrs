import { createHash } from "node:crypto";
import { api, internal } from "../_generated/api";
import { action, internalAction, v } from "../_generated/server";

export const get = action({
  args: { url: v.string() },
  handler: async (ctx, { url }) => {
    const response = await fetch(url, {
      method: "POST",
      body: "hello",
      headers: { "x-from": "me" },
    });
    const text = await response.text();
    await ctx.runMutation(api.messages.send, { room: "outside", body: text });
    return { status: response.status, text, token: ctx.env.TOKEN ?? null };
  },
});

export const both = action({
  handler: async () => {
    const began = Date.now();
    await Promise.all([1, 2, 3].map(() => new Promise((done) => setTimeout(done, 200))));
    return {
      ms: Date.now() - began,
      hash: createHash("sha256").update("a").digest("hex").slice(0, 6),
    };
  },
});

export const soon = action({
  args: { room: v.string() },
  handler: (ctx, { room }) => ctx.scheduler.after(0, internal.admin.outside.quietly, { room }),
});

export const quietly = internalAction({
  args: { room: v.string() },
  handler: async (ctx, { room }) => {
    await ctx.runMutation(internal.messages.system, { room, body: "from an action" });
  },
});

/** Everything a sandbox mustn't let anyone do. */
export const escape = action({
  handler: async () => {
    const tried: Record<string, string> = {};
    const attempt = async (name: string, what: () => unknown) => {
      try {
        tried[name] = `worked: ${JSON.stringify(await what())}`;
      } catch (error) {
        tried[name] = (error as Error).name;
      }
    };
    const outside = globalThis as Record<string, any>;
    await attempt("deno", () => outside.Deno.env.toObject());
    await attempt("worker", () => new outside.Worker("data:text/javascript,1").toString());
    const load = (name: string) => import(name);
    await attempt(
      "files",
      async () => (await load("node:fs")).readFileSync("/etc/hosts", "utf8").length,
    );
    await attempt("write", async () => (await load("node:fs")).writeFileSync("/tmp/mv", "x"));
    await attempt("environment", async () => Object.keys((await load("node:process")).env));
    await attempt("programs", async () =>
      String((await load("node:child_process")).execSync("id")),
    );
    await attempt("network", async () => {
      const socket = (await load("node:net")).connect(5432, "127.0.0.1");
      return new Promise((done, fail) => {
        socket.on("connect", () => done("connected"));
        socket.on("error", fail);
      });
    });
    await attempt("remote", () => load("https://esm.sh/ms"));
    await attempt("threads", async () => {
      const { Worker } = await load("node:worker_threads");
      const one = new Worker("process", { eval: true });
      return new Promise((done, fail) => {
        one.on("online", () => done("online"));
        one.on("error", fail);
      });
    });
    return tried;
  },
});
