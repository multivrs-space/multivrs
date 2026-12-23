// Channels from Angular: messages, and who is here.
//
//   // Among your app's providers. The address answers with a pass for the
//   // signed-in person.
//   provideRealtime({ pass: "/api/realtime" })
//
//   // In a component:
//   room = injectChannel(() => `room:${this.id()}`, { onMessage: ({ data }) => … });
//   {{ room.members().length }} here

import {
  computed,
  DestroyRef,
  type EnvironmentProviders,
  effect,
  InjectionToken,
  inject,
  makeEnvironmentProviders,
  type Signal,
  signal,
  untracked,
} from "@angular/core";
import {
  type ChannelStore,
  channelStore,
  type InChannel,
  type RealtimeStore,
  realtimeStore,
} from "@multivrs/js/stores";
import type { Member, Message, Pass, Status } from "@multivrs/realtime/client";
import { signalOf } from "./provide";

export type { Member, Message, Pass, Status } from "@multivrs/realtime/client";

const REALTIME = new InjectionToken<RealtimeStore | null>("Multivrs realtime");

/** One connection for your app, made when the first channel is joined. */
export function provideRealtime(options: {
  pass: string | (() => Promise<Pass>);
}): EnvironmentProviders {
  return makeEnvironmentProviders([
    {
      provide: REALTIME,
      useFactory: () => {
        // A server renders the page without connecting.
        if (typeof window === "undefined") return null;
        const store = realtimeStore(options);
        inject(DestroyRef).onDestroy(store.close);
        return store;
      },
    },
  ]);
}

export interface InjectChannel<Presence> {
  /** Whether the connection is up. */
  status: Signal<Status>;
  /** Everyone in the channel now, you included. */
  members: Signal<Member<Presence>[]>;
  /** Why joining failed, if it did. */
  error: Signal<Error | null>;
  /** Send to everyone else in the channel. */
  send(event: string, data?: unknown): Promise<void>;
  /** Share something about yourself here, such as a name or a cursor. */
  setPresence(presence: Presence): Promise<void>;
}

/** Join a channel while the component is on the page. `onMessage` hears `event`, or every one. */
export function injectChannel<Data = unknown, Presence = unknown>(
  name: string | (() => string),
  options: {
    event?: string;
    onMessage?: (message: Message<Data>) => void;
    /** What others see about you here. Shared again whenever a signal in it changes. */
    presence?: () => Presence;
  } = {},
): InjectChannel<Presence> {
  const realtime = inject(REALTIME, { optional: true });
  if (realtime === null && typeof window !== "undefined") {
    throw new Error("Multivrs: add provideRealtime({ pass }) to your app's providers.");
  }
  const connection = realtime ? signalOf(realtime) : null;
  const now = signal<InChannel<Presence>>({ error: null, members: [] });
  let joined: ChannelStore<Presence> | null = null;
  effect((onCleanup) => {
    const wanted = typeof name === "string" ? name : name();
    if (!realtime) return;
    untracked(() => {
      const channel = channelStore<Data, Presence>(realtime, wanted, options);
      joined = channel;
      now.set(channel.state());
      const unfollow = channel.subscribe(() => now.set(channel.state()));
      onCleanup(() => {
        unfollow();
        channel.leave();
      });
    });
  });
  effect(() => {
    // Read here, so it's shared again in another channel.
    if (typeof name !== "string") name();
    const mine = options.presence?.();
    // Not connected now: it's sent when the connection is back.
    if (mine !== undefined) joined?.setPresence(mine).catch(() => {});
  });
  const notJoined = () => Promise.reject(new Error("Multivrs: the channel isn't joined yet."));
  return {
    error: computed(() => now().error),
    members: computed(() => now().members),
    send: (event, data) => joined?.send(event, data) ?? notJoined(),
    setPresence: (presence) => joined?.setPresence(presence) ?? notJoined(),
    status: computed(() => connection?.().status ?? "connecting"),
  };
}
