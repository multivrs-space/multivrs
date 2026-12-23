// Your Multivrs Database from Vue, as the signed-in person.
//
//   app.use(createMultivrs({ …, data: { url: "https://…", key: "pk_…" } }));
//
//   const data = useData();
//   const { rows } = useLive(() => data.table("notes").order("id", "desc").limit(20));
//   const { data: messages } = useQuery(api.messages.list, () => ({ room: room.value }));
//   const { run: send, pending } = useMutation(api.messages.send);

import type {
  ArgsOf,
  Data,
  DataError,
  DataOptions,
  FunctionRef,
  Given,
  Listable,
  Live,
  ResultOf,
  Watchable,
} from "@multivrs/data";
import { answerStore, listStore, runStore } from "@multivrs/js/stores";
import {
  type ComputedRef,
  computed,
  type MaybeRefOrGetter,
  onScopeDispose,
  toValue,
  watchEffect,
} from "vue";
import { refTo, useMultivrs } from "./plugin";

export * from "@multivrs/data";

/** A database client that acts as whoever is signed in (or as nobody). */
export function useData(options?: Omit<DataOptions, "token">): Data {
  const multivrs = useMultivrs();
  return options ? multivrs.database(options) : multivrs.data;
}

export interface LiveRows<Row> {
  /** Null until the first rows arrive. */
  rows: ComputedRef<Row[] | null>;
  error: ComputedRef<DataError | null>;
  /** Show a change at once, while it's being saved. */
  preview: Live<Row>["preview"];
}

function useAnswer<Row, All>(query: MaybeRefOrGetter<Watchable<Row, All> | null>) {
  const store = answerStore<Row, All>();
  const answer = refTo(store);
  if (typeof window !== "undefined") {
    watchEffect(() => store.watch(toValue(query)));
    onScopeDispose(() => store.stop());
  }
  return { answer, preview: store.preview };
}

/**
 * Rows that stay up to date while the component is on the page. Give a function
 * to ask again when what it uses changes; null watches nothing yet.
 */
export function useLive<Row>(query: MaybeRefOrGetter<Watchable<Row> | null>): LiveRows<Row> {
  const { answer, preview } = useAnswer(query);
  return {
    error: computed(() => answer.value.error),
    preview,
    rows: computed(() => answer.value.data ?? null),
  };
}

export interface LiveList<Row> extends LiveRows<Row> {
  /** Show another page. */
  more(): void;
  hasMore: ComputedRef<boolean>;
  /** While the first rows, or more of them, are on their way. */
  loading: ComputedRef<boolean>;
}

/**
 * A long list that stays up to date and grows a page at a time, up to 1,000
 * rows: `const posts = useList(() => data.documents("posts"), { size: 20 })`,
 * then `posts.more()`.
 */
export function useList<Row>(
  query: MaybeRefOrGetter<Listable<Row> | null>,
  options?: { size?: number },
): LiveList<Row> {
  const store = listStore<Row>(options);
  const now = refTo(store);
  if (typeof window !== "undefined") {
    watchEffect(() => store.watch(toValue(query)));
    onScopeDispose(() => store.stop());
  }
  return {
    error: computed(() => now.value.error),
    hasMore: computed(() => now.value.hasMore),
    loading: computed(() => now.value.loading),
    more: store.more,
    preview: store.preview,
    rows: computed(() => now.value.rows),
  };
}

export interface LiveAnswer<Result> {
  /** What your query returned. Undefined until it has. */
  data: ComputedRef<Result | undefined>;
  loading: ComputedRef<boolean>;
  error: ComputedRef<DataError | null>;
  /** Show a change at once, while it's being saved. */
  preview: Live<unknown, Result>["preview"];
}

/** The arguments themselves, a ref or a function; or "skip" to wait. */
type Asking<Ref> = keyof ArgsOf<Ref> extends never
  ? [args?: MaybeRefOrGetter<ArgsOf<Ref> | "skip" | undefined>]
  : [args: MaybeRefOrGetter<ArgsOf<Ref> | "skip">];

/** What one of your query functions returns, up to date while the component is there. */
export function useQuery<Ref extends FunctionRef<"query">>(
  ref: Ref,
  ...[args]: Asking<Ref>
): LiveAnswer<ResultOf<Ref>> {
  const data = useData();
  const { answer, preview } = useAnswer<unknown, ResultOf<Ref>>(() => {
    const given = toValue(args as MaybeRefOrGetter<unknown>);
    return given === "skip"
      ? null
      : (data.query(ref, ...([given] as Given<Ref>)) as Watchable<unknown, ResultOf<Ref>>);
  });
  return {
    data: computed(() => answer.value.data),
    error: computed(() => answer.value.error),
    loading: computed(() => answer.value.loading),
    preview,
  };
}

export interface Runs<Ref> {
  /** Run it. Fails with a DataError, which `error` holds as well. */
  run(...args: Given<Ref>): Promise<ResultOf<Ref>>;
  pending: ComputedRef<boolean>;
  error: ComputedRef<DataError | null>;
}

function useRun<Ref extends FunctionRef>(ref: Ref): Runs<Ref> {
  const data = useData();
  const store = runStore(() => data, ref);
  const now = refTo(store);
  return {
    error: computed(() => now.value.error),
    pending: computed(() => now.value.pending),
    run: store.run,
  };
}

/** One of your mutations, to run from a component. */
export const useMutation = <Ref extends FunctionRef<"mutation">>(ref: Ref): Runs<Ref> =>
  useRun(ref);

/** One of your actions, to run in the same way. */
export const useAction = <Ref extends FunctionRef<"action">>(ref: Ref): Runs<Ref> => useRun(ref);
