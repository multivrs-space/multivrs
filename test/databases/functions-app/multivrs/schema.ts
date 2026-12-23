import { collection, defineSchema, v } from "./_generated/server";

export default defineSchema({
  messages: collection({
    room: v.string(),
    author: v.string(),
    body: v.string(),
    likes: v.optional(v.number()),
  }).index("room", "likes"),
  articles: collection({
    title: v.string(),
    text: v.string(),
    topic: v.string(),
    embedding: v.optional(v.array(v.number())),
  })
    .search("title", "text")
    .vector("embedding", 3),
  counters: collection({ name: v.string(), n: v.integer() }),
});
