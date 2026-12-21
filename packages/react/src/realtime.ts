"use client";

// Realtime from React: live messages and who's here.
//
//   <RealtimeProvider pass="/api/realtime/pass">
//   const { members, send } = useChannel("room:1", { onMessage: (m) => … });
//
// `pass` is a route on your server that answers with createPass from
// @multivrs/realtime, so your server decides who may join what.

export type { Member, Message, Pass, Status } from "@multivrs/realtime/client";
export { RealtimeProvider, type UseChannel, useChannel } from "./realtime-provider";
