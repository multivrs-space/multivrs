import { api, internal } from "./_generated/api";
import { AppError, internalMutation, mutation, query, v } from "./_generated/server";

export const list = query({
  args: { room: v.string() },
  handler: (ctx, { room }) =>
    ctx.db.documents("messages").where("room", "eq", room).order("_createdAt").list(),
});

export const count = query({
  args: { room: v.string() },
  returns: v.number(),
  handler: async (ctx, { room }) => (await ctx.runQuery(api.messages.list, { room })).length,
});

export const mine = query({
  handler: (ctx) => ctx.db.documents("messages").where("author", "eq", ctx.auth.require()).list(),
});

export const send = mutation({
  args: { room: v.string(), body: v.string() },
  handler: async (ctx, { room, body }) => {
    if (body === "rude") throw new AppError("Be nice.", { word: body });
    console.log("sending to", room);
    return ctx.db.documents("messages").create({ room, body, author: ctx.auth.userId ?? "nobody" });
  },
});

/** Writes, then fails: nothing may be left of it. */
export const half = mutation({
  args: { room: v.string() },
  handler: async (ctx, { room }) => {
    await ctx.db.documents("messages").create({ room, body: "half", author: "x" });
    throw new Error("secret detail");
  },
});

/** One part fails and is undone; the rest stays. */
export const partly = mutation({
  args: { room: v.string() },
  handler: async (ctx, { room }) => {
    await ctx.db.documents("messages").create({ room, body: "kept", author: "x" });
    const failed = await ctx.runMutation(api.messages.half, { room }).then(
      () => false,
      () => true,
    );
    return { failed };
  },
});

export const later = mutation({
  args: { room: v.string(), ms: v.number() },
  handler: (ctx, { room, ms }) =>
    ctx.scheduler.after(ms, internal.messages.system, { room, body: "later" }),
});

export const never = mutation({
  args: { room: v.string() },
  handler: async (ctx, { room }) => {
    const id = await ctx.scheduler.after(600, internal.messages.system, { room, body: "never" });
    await ctx.scheduler.cancel(id);
  },
});

/** Scheduled by something that fails, so it mustn't happen. */
export const broken = mutation({
  args: { room: v.string() },
  handler: async (ctx, { room }) => {
    await ctx.scheduler.after(0, internal.messages.system, { room, body: "broken" });
    throw new Error("after scheduling");
  },
});

export const system = internalMutation({
  args: { room: v.string(), body: v.string() },
  handler: async (ctx, { room, body }) => {
    await ctx.db.documents("messages").create({ room, body, author: "system" });
  },
});
