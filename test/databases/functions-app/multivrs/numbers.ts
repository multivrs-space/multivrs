import { mutation, query, v } from "./_generated/server";

export const add = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const counters = ctx.db.documents("counters");
    const [found] = await counters.where("name", "eq", name).list();
    if (found) await counters.update(found._id, { set: { n: found.n + 1 } });
    else await counters.create({ name, n: 1 });
  },
});

export const get = query({
  args: { name: v.string() },
  handler: async (ctx, { name }) =>
    (await ctx.db.documents("counters").where("name", "eq", name).list())[0]?.n ?? 0,
});

/** Reads a table, in SQL. */
export const orders = query({
  args: { atLeast: v.number() },
  handler: async (ctx, { atLeast }) => {
    const [row] = await ctx.db.sql<{ total: number }>`
      SELECT coalesce(sum(amount), 0)::int AS total FROM orders WHERE amount >= ${atLeast}`;
    return row?.total;
  },
});

export const order = mutation({
  args: { note: v.string(), amount: v.number() },
  handler: async (ctx, { note, amount }) => {
    const [row] = await ctx.db.sql<{ id: number; note: string }>`
      INSERT INTO orders (note, amount) VALUES (${note}, ${amount}) RETURNING id, note`;
    const again = await ctx.db.table("orders").where("id", "eq", row?.id).rows();
    return { row, again };
  },
});

export const sneaky = query({
  handler: (ctx) => ctx.db.sql`DELETE FROM orders`,
});

export const forever = query({
  handler: () => {
    for (;;);
  },
});

export const greedy = query({
  handler: () => {
    const all: number[][] = [];
    for (;;) all.push(new Array(1_000_000).fill(1.5));
  },
});

/** One statement at a time, whatever is written. */
export const two = mutation({
  handler: (ctx) => ctx.db.sql`INSERT INTO orders (note) VALUES ('x'); DELETE FROM orders`,
});

/** Asks for nothing, to see what a call costs by itself. */
export const nothing = query({ handler: () => null });
