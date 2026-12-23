import { action, mutation, query, v } from "./_generated/server";

export const add = mutation({
  args: {
    title: v.string(),
    text: v.string(),
    topic: v.string(),
    embedding: v.optional(v.array(v.number())),
  },
  handler: (ctx, article) => ctx.db.documents("articles").create(article),
});

export const search = query({
  args: { words: v.string(), topic: v.optional(v.string()) },
  handler: async (ctx, { words, topic }) => {
    const found = ctx.db.documents("articles").search(words);
    const list = await (topic ? found.where("topic", "eq", topic) : found).list();
    return list.map((one) => ({ title: one.title, score: one._score }));
  },
});

export const near = query({
  args: { vector: v.array(v.number()), words: v.optional(v.string()) },
  handler: async (ctx, { vector, words }) => {
    const near = ctx.db.documents("articles").near("embedding", vector).limit(2);
    return (await (words ? near.search(words) : near).list()).map((one) => one.title);
  },
});

/** An action goes straight to the database too. */
export const copy = action({
  args: { title: v.string() },
  handler: async (ctx, { title }) => {
    const articles = ctx.db.documents("articles");
    const [found] = await articles.search(title).limit(1).list();
    const [row] = await ctx.db.sql<{ n: number }>`SELECT ${2}::int AS n`;
    if (found) await articles.create({ title: `${title} ${row?.n}`, text: "", topic: "copy" });
    return (await articles.where("topic", "eq", "copy").list()).map((one) => one.title);
  },
});
