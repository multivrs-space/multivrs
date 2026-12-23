// Live rows, uploads and channels as small stores: a value, and a way to hear
// when it changes. The Vue, Svelte and Angular SDKs are made with these.

import {
  type Data,
  type DataError,
  type FunctionRef,
  firstPages,
  type Given,
  type Listable,
  type Live,
  type ResultOf,
  type Watchable,
} from "@multivrs/data";
import {
  type Channel,
  type ConnectOptions,
  connect,
  type Member,
  type Message,
  type Status,
} from "@multivrs/realtime/client";
import { type UploadedFile, upload } from "@multivrs/storage/client";

export interface Store<State> {
  /** The same object until something changes. */
  state(): State;
  subscribe(listener: () => void): () => void;
}

function storeOf<State extends object>(initial: State) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    set(change: Partial<State>) {
      state = { ...state, ...change };
      for (const listener of listeners) listener();
    },
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const errorFrom = (thrown: unknown) =>
  thrown instanceof Error ? thrown : new Error(String(thrown));

export interface Answer<All> {
  /** Undefined until the first answer. */
  data: All | undefined;
  loading: boolean;
  error: DataError | null;
}

export interface AnswerStore<Row, All> extends Store<Answer<All>> {
  /** Watch this from now on, or nothing with null. The same question goes on as it was. */
  watch(query: Watchable<Row, All> | null): void;
  /** Show a change at once, while it's being saved. */
  preview: Live<Row, All>["preview"];
  stop(): void;
}

/** What a query or function answers, kept up to date. */
export function answerStore<Row, All>(): AnswerStore<Row, All> {
  const store = storeOf<Answer<All>>({ data: undefined, error: null, loading: false });
  let key: string | null = null;
  let live: Live<Row, All> | null = null;
  const stop = () => {
    live?.stop();
    live = null;
    key = null;
  };
  return {
    preview: (saving, change) => live?.preview(saving, change) ?? saving,
    state: store.state,
    stop,
    subscribe: store.subscribe,
    watch(query) {
      if ((query?.key ?? null) === key) return;
      stop();
      key = query?.key ?? null;
      store.set({ data: undefined, error: null, loading: query !== null });
      const mine = key;
      live =
        query?.live(
          (data) => mine === key && store.set({ data, error: null, loading: false }),
          (error) => mine === key && store.set({ data: undefined, error, loading: false }),
        ) ?? null;
    },
  };
}

export interface Listed<Row> {
  /** Null until the first rows arrive. */
  rows: Row[] | null;
  hasMore: boolean;
  /** While the first rows, or more of them, are on their way. */
  loading: boolean;
  error: DataError | null;
}

export interface ListStore<Row> extends Store<Listed<Row>> {
  /** Watch this from now on, or nothing with null. The same question goes on as it was. */
  watch(query: Listable<Row> | null): void;
  /** Show another page. */
  more(): void;
  /** Show a change at once, while it's being saved. */
  preview: Live<Row>["preview"];
  stop(): void;
}

/** A long list, kept up to date, that grows a page at a time. */
export function listStore<Row>({ size = 20 }: { size?: number } = {}): ListStore<Row> {
  const store = storeOf<Listed<Row>>({ error: null, hasMore: false, loading: false, rows: null });
  const answers = answerStore<Row, Row[]>();
  let asked: Listable<Row> | null = null;
  let pages = 1;
  let split: ReturnType<typeof firstPages<Row>>["split"] | null = null;
  answers.subscribe(() => {
    const { data, error, loading } = answers.state();
    // What was there stays while there's more on the way.
    store.set({ error, loading, ...(data && split?.(data)) });
  });
  const ask = () => {
    const list = asked && firstPages(asked, size, pages);
    split = list?.split ?? null;
    answers.watch(list?.query ?? null);
  };
  return {
    more() {
      pages += 1;
      ask();
    },
    preview: answers.preview,
    state: store.state,
    stop: answers.stop,
    subscribe: store.subscribe,
    watch(query) {
      if ((query?.key ?? null) === (asked?.key ?? null)) return;
      asked = query;
      pages = 1;
      store.set({ hasMore: false, rows: null });
      ask();
    },
  };
}

export interface Running {
  /** While at least one is under way. */
  pending: boolean;
  /** Why the last one failed. */
  error: DataError | null;
}

export interface RunStore<Ref> extends Store<Running> {
  run(...args: Given<Ref>): Promise<ResultOf<Ref>>;
}

/** One of your mutations or actions, and whether it's under way. */
export function runStore<Ref extends FunctionRef>(data: () => Data, ref: Ref): RunStore<Ref> {
  const store = storeOf<Running>({ error: null, pending: false });
  let running = 0;
  return {
    async run(...args) {
      running += 1;
      store.set({ error: null, pending: true });
      try {
        return await data().run(ref, ...args);
      } catch (thrown) {
        store.set({ error: thrown as DataError });
        throw thrown;
      } finally {
        running -= 1;
        store.set({ pending: running > 0 });
      }
    },
    state: store.state,
    subscribe: store.subscribe,
  };
}

export interface Uploading {
  /** How much of the current file has been sent, from 0 to 1. */
  progress: number;
  uploading: boolean;
  error: Error | null;
  /** The last file that finished. */
  file: UploadedFile | null;
}

export interface UploadStore extends Store<Uploading> {
  upload(file: File, options?: { pathname?: string }): Promise<UploadedFile>;
  /** Stop the one in progress. */
  cancel(): void;
}

/** Uploads one file at a time; a new one takes the place of the last. */
export function uploadStore({ endpoint }: { endpoint: string }): UploadStore {
  const store = storeOf<Uploading>({ error: null, file: null, progress: 0, uploading: false });
  let current: AbortController | null = null;
  return {
    cancel: () => current?.abort(),
    state: store.state,
    subscribe: store.subscribe,
    async upload(file, { pathname } = {}) {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      const mine = (change: Partial<Uploading>) => {
        if (current === controller) store.set(change);
      };
      mine({ error: null, progress: 0, uploading: true });
      try {
        const done = await upload(file, {
          endpoint,
          onProgress: (progress) => mine({ progress }),
          pathname,
          signal: controller.signal,
        });
        mine({ file: done });
        return done;
      } catch (thrown) {
        const error = errorFrom(thrown);
        mine({ error });
        throw error;
      } finally {
        mine({ uploading: false });
        if (current === controller) current = null;
      }
    },
  };
}

export interface RealtimeStore extends Store<{ status: Status }> {
  channel(name: string): Channel;
  close(): void;
}

/** One connection for the page. */
export function realtimeStore({ pass }: Pick<ConnectOptions, "pass">): RealtimeStore {
  const store = storeOf<{ status: Status }>({ status: "connecting" });
  const connection = connect({ onStatus: (status) => store.set({ status }), pass });
  return {
    channel: (name) => connection.channel(name),
    close: () => connection.close(),
    state: store.state,
    subscribe: store.subscribe,
  };
}

export interface InChannel<Presence> {
  /** Everyone in it now, you included. */
  members: Member<Presence>[];
  /** Why joining failed, if it did. */
  error: Error | null;
}

export interface ChannelStore<Presence> extends Store<InChannel<Presence>> {
  /** Send to everyone else in it. */
  send(event: string, data?: unknown): Promise<void>;
  /** Share something about yourself here, such as a name or a cursor. */
  setPresence(presence: Presence): Promise<void>;
  leave(): void;
}

/** Join a channel until `leave()`. */
export function channelStore<Data = unknown, Presence = unknown>(
  realtime: Pick<RealtimeStore, "channel">,
  name: string,
  { event = "*", onMessage }: { event?: string; onMessage?: (message: Message<Data>) => void } = {},
): ChannelStore<Presence> {
  const store = storeOf<InChannel<Presence>>({ error: null, members: [] });
  const channel = realtime.channel(name);
  const stops = [
    channel.on<Data>(event, (message) => onMessage?.(message)),
    channel.onMembers<Presence>((members) => store.set({ members })),
    channel.onError((error) => store.set({ error })),
  ];
  return {
    leave() {
      for (const stop of stops) stop();
      channel.leave();
    },
    send: (sent, data) => channel.send(sent, data),
    setPresence: (presence) => channel.setPresence(presence),
    state: store.state,
    subscribe: store.subscribe,
  };
}
