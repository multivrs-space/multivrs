// Your Multivrs Database from Nuxt, on the server, as the signed-in person.
//
//   import { dataAs } from "@multivrs/nuxt/data";
//   const db = dataAs(session, { url: "https://…", key: "pk_…" });
//   const notes = await db.table("notes").order("id", "desc").limit(20).rows();
//
// The person's token goes with every request, so each table's access rules
// apply to them.
//
// In components, as whoever is signed in: useQuery(), useMutation(), useLive(), useList().

export * from "@multivrs/data";
export { dataAs } from "@multivrs/data/person";
export {
  type LiveAnswer,
  type LiveList,
  type LiveRows,
  type Runs,
  useAction,
  useData,
  useList,
  useLive,
  useMutation,
  useQuery,
} from "@multivrs/vue/data";
