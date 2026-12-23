import { api, internal } from "./_generated/api";
import { action, cron, http, internalAction, onChange } from "./_generated/server";

export const hello = cron({
  every: { seconds: 1 },
  handler: (ctx) => ctx.runMutation(internal.messages.system, { room: "cron", body: "tick" }),
});

export const mondays = cron({ every: { cron: "0 9 * * 1" }, handler: () => {} });

export const hook = http({
  path: "/hook",
  handler: async (ctx, request) => {
    const { body } = (await request.json()) as { body: string };
    await ctx.runMutation(api.messages.send, { room: "hook", body });
    return Response.json(
      { got: body, from: request.headers.get("x-from") },
      { status: 201, headers: { "set-cookie": "a=b", "x-mine": "yes" } },
    );
  },
});

export const files = http({
  path: "/files/*",
  method: "GET",
  handler: (_, request) => {
    const { pathname, search } = new URL(request.url);
    return new Response(pathname + search);
  },
});

/** Follows a collection… */
export const messageAdded = onChange({
  documents: "messages",
  when: ["insert"],
  handler: async (ctx, { now, before, type }) => {
    if (now?.room !== "followed") return;
    await ctx.db.documents("counters").create({ name: `${type} ${now.body} ${before}`, n: 1 });
  },
});

/** …and a table, whoever changes it. */
export const orderChanged = onChange({
  table: "orders",
  when: ["update", "delete"],
  handler: async (ctx, { now, before, type }) => {
    const name = `${type} ${before?.amount} ${now?.amount}`;
    await ctx.db.documents("counters").create({ name, n: 1 });
  },
});

export const shaky = internalAction({
  retries: 2,
  handler: async (ctx) => {
    await ctx.db.documents("counters").create({ name: "shaky", n: 1 });
    const tries = await ctx.db.documents("counters").where("name", "eq", "shaky").list();
    if (tries.length < 2) throw new Error("not yet");
  },
});

export const startShaky = action({
  handler: (ctx) => ctx.scheduler.after(0, internal.events.shaky),
});

export const noKey = action({ handler: (ctx) => ctx.storage.list() });
