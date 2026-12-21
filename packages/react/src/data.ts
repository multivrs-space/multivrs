"use client";

// Your Multivrs Database from React, as the signed-in person.
//
//   <MultivrsProvider data={{ url: "https://…", key: "pk_…" }}>
//   const db = useData();
//   const notes = await db.table("notes").order("id", "desc").limit(20).rows();
//
// Every request carries the person's token, so each table's access rules apply.

import { createData, type Data, type DataOptions } from "@multivrs/data";
import { useMemo } from "react";
import { useMultivrs } from "./provider";

export * from "@multivrs/data";

/** A database client that acts as whoever is signed in (or as nobody). */
export function useData(options?: Omit<DataOptions, "token">): Data {
  const { source, data } = useMultivrs();
  const settings = options ?? data;
  if (!settings)
    throw new Error(
      "Multivrs: pass data={{ url, key }} to MultivrsProvider, or the same to useData().",
    );
  const { url, key } = settings;
  return useMemo(
    () => createData({ url, key, token: () => source.getToken() }),
    [url, key, source],
  );
}
