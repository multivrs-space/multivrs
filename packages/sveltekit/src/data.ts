// Your Multivrs Database from SvelteKit, on the server, as the signed-in person.
//
//   import { dataAs } from "@multivrs/sveltekit/data";
//   const db = dataAs(session, { url: "https://…", key: "pk_…" });
//   const notes = await db.table("notes").order("id", "desc").limit(20).rows();
//
// The person's token goes with every request, so each table's access rules
// apply to them.
//
// In components, as whoever is signed in: useQuery(), useMutation(), useLive(), useList().

export { dataAs } from "@multivrs/data/person";
export * from "@multivrs/svelte/data";
