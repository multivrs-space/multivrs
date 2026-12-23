// Channels from Svelte: messages, and who is here.
//
//   // Once, high up. The address answers with a pass for the signed-in person.
//   provideRealtime({ pass: "/api/realtime" });
//
//   // Anywhere below it:
//   const room = useChannel(() => `room:${id}`, { onMessage: ({ data }) => … });
//   {room.members.length} here

import {
  type ChannelStore,
  channelStore,
  type InChannel,
  type RealtimeStore,
  realtimeStore,
} from "@multivrs/js/stores";
import type { Member, Message, Pass, Status } from "@multivrs/realtime/client";
import { getContext, hasContext, onDestroy, setContext } from "svelte";
import { reading } from "./context";

export type { Member, Message, Pass, Status } from "@multivrs/realtime/client";

const KEY = Symbol.for("multivrs.realtime");

/** One connection for this component and everything in it. */
export function provideRealtime(options: { pass: string | (() => Promise<Pass>) }): void {
  // A server renders the page without connecting.
  const store = typeof window === "undefined" ? null : realtimeStore(options);
  setContext(KEY, store);
  if (store) onDestroy(store.close);
}

export interface UseChannel<Presence> {
  /** Whether the connection is up. */
  readonly status: Status;
  /** Everyone in the channel now, you included. */
  readonly members: Member<Presence>[];
  /** Why joining failed, if it did. */
  readonly error: Error | null;
  /** Send to everyone else in the channel. */
  send(event: string, data?: unknown): Promise<void>;
  /** Share something about yourself here, such as a name or a cursor. */
  setPresence(presence: Presence): Promise<void>;
}

/** Join a channel while the component is on the page. `onMessage` hears `event`, or every one. */
export function useChannel<Data = unknown, Presence = unknown>(
  name: string | (() => string),
  options: {
    event?: string;
    onMessage?: (message: Message<Data>) => void;
    /** What others see about you here. Shared again whenever it changes. */
    presence?: () => Presence;
  } = {},
): UseChannel<Presence> {
  if (!hasContext(KEY)) {
    throw new Error("Multivrs: call provideRealtime({ pass }) in a component above this one.");
  }
  const realtime = getContext<RealtimeStore | null>(KEY);
  const connection = realtime ? reading(realtime) : null;
  let now = $state.raw<InChannel<Presence>>({ error: null, members: [] });
  let joined: ChannelStore<Presence> | null = null;
  $effect(() => {
    if (!realtime) return;
    const channel = channelStore<Data, Presence>(
      realtime,
      typeof name === "string" ? name : name(),
      options,
    );
    joined = channel;
    now = channel.state();
    const unfollow = channel.subscribe(() => {
      now = channel.state();
    });
    return () => {
      unfollow();
      channel.leave();
    };
  });
  $effect(() => {
    // Read here, so it's shared again in another channel.
    if (typeof name === "function") name();
    const mine = options.presence?.();
    // Not connected now: it's sent when the connection is back.
    if (mine !== undefined) joined?.setPresence($state.snapshot(mine) as Presence).catch(() => {});
  });
  const notJoined = () => Promise.reject(new Error("Multivrs: the channel isn't joined yet."));
  return {
    get error() {
      return now.error;
    },
    get members() {
      return now.members;
    },
    send: (event, data) => joined?.send(event, data) ?? notJoined(),
    setPresence: (presence) => joined?.setPresence(presence) ?? notJoined(),
    get status() {
      return connection?.().status ?? "connecting";
    },
  };
}
