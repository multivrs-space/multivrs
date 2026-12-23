"use client";

// Your Multivrs Database from React, as the signed-in person.
//
//   <MultivrsProvider data={{ url: "https://…", key: "pk_…" }}>
//   const data = useData();
//   const { rows } = useLive(data.table("notes").order("id", "desc").limit(20));
//
// Every request carries the person's token, so each table's access rules
// apply. Without Multivrs Auth, make the client yourself with createData().

import { createData, type Data, type DataOptions } from "@multivrs/data";
import { useMultivrs } from "./provider";
import type { SessionSource } from "./session";

export * from "@multivrs/data";
export { type LiveResult, useLive } from "@multivrs/data/react";

/** One client per database, so every component shares its live connection. */
const clients = new WeakMap<SessionSource, Map<string, Data>>();

function clientFor(source: SessionSource, { url, key }: Omit<DataOptions, "token">): Data {
  const made = clients.get(source) ?? new Map<string, Data>();
  clients.set(source, made);
  const name = `${url} ${key}`;
  const known = made.get(name);
  if (known) return known;

  const data = createData({ url, key, token: () => source.getToken() });
  made.set(name, data);
  const who = () => {
    const { userId, sessionId, organization } = source.state();
    return `${userId} ${sessionId} ${organization?.id}`;
  };
  let before = who();
  source.subscribe(() => {
    const now = who();
    if (now === before) return;
    before = now;
    data.signInChanged();
  });
  return data;
}

/** A database client that acts as whoever is signed in (or as nobody). */
export function useData(options?: Omit<DataOptions, "token">): Data {
  const { source, data } = useMultivrs();
  const settings = options ?? data;
  if (!settings)
    throw new Error(
      "Multivrs: pass data={{ url, key }} to MultivrsProvider, or the same to useData().",
    );
  return clientFor(source, settings);
}
