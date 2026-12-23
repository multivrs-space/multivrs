// Your Multivrs Database from Express, as the signed-in person.
//
//   import { dataAs } from "@multivrs/express/data";
//   const db = dataAs(getAuth(req), { url: "https://…", key: "pk_…" });
//   const notes = await db.table("notes").order("id", "desc").limit(20).rows();
//
// The person's token goes with every request, so each table's access rules
// apply to them.

export * from "@multivrs/data";
export { dataAs } from "@multivrs/data/person";
