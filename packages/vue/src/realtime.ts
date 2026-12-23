// Channels from Vue: messages, and who is here.
//
//   // Once, high up. The address answers with a pass for the signed-in person.
//   provideRealtime({ pass: "/api/realtime" });
//
//   // Anywhere below it:
//   const { members, send } = useChannel("room:1", { onMessage: ({ data }) => … });

import {
  type ChannelStore,
  channelStore,
  type RealtimeStore,
  realtimeStore,
} from "@multivrs/js/stores";
import type { Member, Message, Pass, Status } from "@multivrs/realtime/client";
import {
  type ComputedRef,
  computed,
  type InjectionKey,
  inject,
  type MaybeRefOrGetter,
  onScopeDispose,
  provide,
  shallowRef,
  toValue,
  watch,
} from "vue";
import { refTo } from "./plugin";

export type { Member, Message, Pass, Status } from "@multivrs/realtime/client";

const KEY: InjectionKey<RealtimeStore | null> = Symbol.for("multivrs.realtime");

/** One connection for this component and everything in it. */
export function provideRealtime(options: { pass: string | (() => Promise<Pass>) }) {
  // A server renders the page without connecting.
  const store = typeof window === "undefined" ? null : realtimeStore(options);
  provide(KEY, store);
  if (store) onScopeDispose(store.close);
}

export interface UseChannel<Presence> {
  /** Whether the connection is up. */
  status: ComputedRef<Status>;
  /** Everyone in the channel now, you included. */
  members: ComputedRef<Member<Presence>[]>;
  /** Send to everyone else in the channel. */
  send(event: string, data?: unknown): Promise<void>;
  /** Share something about yourself here, such as a name or a cursor. */
  setPresence(presence: Presence): Promise<void>;
  /** Why joining failed, if it did. */
  error: ComputedRef<Error | null>;
}

/** Join a channel while the component is on the page. `onMessage` hears `event`, or every one. */
export function useChannel<Data = unknown, Presence = unknown>(
  name: MaybeRefOrGetter<string>,
  options: {
    event?: string;
    onMessage?: (message: Message<Data>) => void;
    /** What others see about you here. Shared again whenever it changes. */
    presence?: MaybeRefOrGetter<Presence>;
  } = {},
): UseChannel<Presence> {
  const realtime = inject(KEY, undefined);
  if (realtime === undefined) {
    throw new Error("Multivrs: call provideRealtime({ pass }) in a component above this one.");
  }
  const connection = realtime ? refTo(realtime) : null;
  const now = shallowRef<{ error: Error | null; members: Member<Presence>[] }>({
    error: null,
    members: [],
  });
  let joined: ChannelStore<Presence> | null = null;
  if (realtime) {
    const stop = watch(
      () => toValue(name),
      (wanted, _, onCleanup) => {
        const channel = channelStore<Data, Presence>(realtime, wanted, options);
        joined = channel;
        now.value = channel.state();
        const unfollow = channel.subscribe(() => {
          now.value = channel.state();
        });
        const unshare = watch(
          () => toValue(options.presence),
          // Not connected now: it's sent when the connection is back.
          (mine) => mine !== undefined && channel.setPresence(mine as Presence).catch(() => {}),
          { deep: true, immediate: true },
        );
        onCleanup(() => {
          unshare();
          unfollow();
          channel.leave();
        });
      },
      { immediate: true },
    );
    onScopeDispose(stop);
  }
  const notJoined = () => Promise.reject(new Error("Multivrs: the channel isn't joined yet."));
  return {
    error: computed(() => now.value.error),
    members: computed(() => now.value.members),
    send: (event, data) => joined?.send(event, data) ?? notJoined(),
    setPresence: (presence) => joined?.setPresence(presence) ?? notJoined(),
    status: computed(() => connection?.value.status ?? "connecting"),
  };
}
