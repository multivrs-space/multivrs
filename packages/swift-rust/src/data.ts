// Your Multivrs Database from swift-rust.
//
//   import { dataAs } from "@multivrs/swift-rust/data";
//   // The address and public key are on your database's API page.
//   const db = dataAs(await auth(), { url: "https://…", key: "pk_…" });
//   const notes = await db.table("notes").order("id", "desc").limit(20).rows();
//
// The signed-in person's token goes with every request, so each table's
// access rules apply to them.
//
// In components, as whoever is signed in: useQuery(), useMutation(), useLive(), useList().

export * from "@multivrs/data";
export { dataAs } from "@multivrs/data/person";
export {
  type ListResult,
  type LiveResult,
  type QueryResult,
  type RunResult,
  useAction,
  useData,
  useList,
  useLive,
  useMutation,
  useQuery,
} from "@multivrs/react/data/hooks";
