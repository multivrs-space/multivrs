"use client";

// Your Multivrs Database from React, as the signed-in person.
//
//   <MultivrsProvider data={{ url: "https://…", key: "pk_…" }}>
//   const data = useData();
//   const { rows } = useLive(data.table("notes").order("id", "desc").limit(20));
//
// Every request carries the person's token, so each table's access rules
// apply. Without Multivrs Auth, make the client yourself with createData().

import type { Data, DataOptions, FunctionRef, Given } from "@multivrs/data";
import { dataFor } from "@multivrs/data/person";
import { useQueryOf, useRunOf } from "@multivrs/data/react";
import { useMultivrs } from "./provider";

export {
  type ListResult,
  type LiveResult,
  type QueryResult,
  type RunResult,
  useList,
  useLive,
} from "@multivrs/data/react";

/** A database client that acts as whoever is signed in (or as nobody). */
export function useData(options?: Omit<DataOptions, "token">): Data {
  const { source, data } = useMultivrs();
  const settings = options ?? data;
  if (!settings)
    throw new Error(
      "Multivrs: pass data={{ url, key }} to MultivrsProvider, or the same to useData().",
    );
  return dataFor(source, settings);
}

/**
 * What one of your query functions returns, up to date while the component is
 * on the page. Pass "skip" instead of its arguments to wait.
 *
 *   const { data, loading } = useQuery(api.messages.list, { room });
 */
export function useQuery<Ref extends FunctionRef<"query">>(
  ref: Ref,
  ...args: Given<Ref> | [args: "skip"]
) {
  return useQueryOf(useData(), ref, ...args);
}

/** One of your mutations: `const { run, pending } = useMutation(api.messages.send)`. */
export function useMutation<Ref extends FunctionRef<"mutation">>(ref: Ref) {
  return useRunOf(useData(), ref);
}

/** One of your actions, to run in the same way. */
export function useAction<Ref extends FunctionRef<"action">>(ref: Ref) {
  return useRunOf(useData(), ref);
}
