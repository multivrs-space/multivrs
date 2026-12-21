// Your Multivrs Database from Express, as the signed-in person.
//
//   import { dataAs } from "@multivrs/express/data";
//   const db = dataAs(getAuth(req), { url: "https://…", key: "pk_…" });
//   const notes = await db.table("notes").order("id", "desc").limit(20).rows();
//
// The person's token goes with every request, so each table's access rules
// apply to them.

import type { AuthState } from "@multivrs/auth/web";
import { createData, type Data, type DataOptions } from "@multivrs/data";

export * from "@multivrs/data";

/** A database client that acts as this person (or as nobody, when null). */
export function dataAs(
  session: Pick<AuthState, "token"> | null,
  options: Omit<DataOptions, "token">,
): Data {
  return createData({ ...options, token: () => session?.token ?? null });
}
