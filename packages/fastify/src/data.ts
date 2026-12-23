// Your Multivrs Database from Fastify, on the server, as the signed-in person.
//
//   import { dataAs } from "@multivrs/fastify/data";
//   const db = dataAs(session, { url: "https://…", key: "pk_…" });
//   const notes = await db.table("notes").order("id", "desc").limit(20).rows();
//
// The person's token goes with every request, so each table's access rules
// apply to them.

export * from "@multivrs/data";
export { dataAs } from "@multivrs/data/person";
