"use client";

// Your Multivrs Database from React, as the signed-in person.
//
//   <MultivrsProvider data={{ url: "https://…", key: "pk_…" }}>
//   const data = useData();
//   const { rows } = useLive(data.table("notes").order("id", "desc").limit(20));
//
// Every request carries the person's token, so each table's access rules
// apply. Without Multivrs Auth, make the client yourself with createData().

export * from "@multivrs/data";
export * from "@multivrs/react/data/hooks";
