// Your Multivrs Database from Svelte, as the signed-in person.
//
//   provideMultivrs({ …, data: { url: "https://…", key: "pk_…" } });
//
//   const data = useData();
//   const notes = useLive(() => data.table("notes").order("id", "desc").limit(20));
//   const messages = useQuery(api.messages.list, () => ({ room }));
//   const send = useMutation(api.messages.send);
//
//   {#each notes.rows ?? [] as note}…{/each}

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
import { reading, useMultivrs } from "./context";

export * from "@multivrs/data";

/** A database client that acts as whoever is signed in (or as nobody). */
export function useData(options?: Omit<DataOptions, "token">): Data {
  const multivrs = useMultivrs();
  return options ? multivrs.database(options) : multivrs.data;
}

function useAnswer<Row, All>(query: () => Watchable<Row, All> | null) {
  const store = answerStore<Row, All>();
  $effect(() => store.watch(query()));
  $effect(() => () => store.stop());
  return { answer: reading(store), preview: store.preview };
}

export interface LiveRows<Row> {
  /** Null until the first rows arrive. */
  readonly rows: Row[] | null;
  readonly error: DataError | null;
  /** Show a change at once, while it's being saved. */
  preview: Live<Row>["preview"];
}

/**
 * Rows that stay up to date while the component is on the page. It asks again
 * when what the function uses changes; null watches nothing yet.
 */
export function useLive<Row>(query: () => Watchable<Row> | null): LiveRows<Row> {
  const { answer, preview } = useAnswer(query);
  return {
    get error() {
      return answer().error;
    },
    preview,
    get rows() {
      return answer().data ?? null;
    },
  };
}

export interface LiveList<Row> extends LiveRows<Row> {
  /** Show another page. */
  more(): void;
  readonly hasMore: boolean;
  /** While the first rows, or more of them, are on their way. */
  readonly loading: boolean;
}

/**
 * A long list that stays up to date and grows a page at a time, up to 1,000
 * rows: `const posts = useList(() => data.documents("posts"), { size: 20 })`,
 * then `posts.more()`.
 */
export function useList<Row>(
  query: () => Listable<Row> | null,
  options?: { size?: number },
): LiveList<Row> {
  const store = listStore<Row>(options);
  $effect(() => store.watch(query()));
  $effect(() => () => store.stop());
  const now = reading(store);
  return {
    get error() {
      return now().error;
    },
    get hasMore() {
      return now().hasMore;
    },
    get loading() {
      return now().loading;
    },
    more: store.more,
    preview: store.preview,
    get rows() {
      return now().rows;
    },
  };
}

export interface LiveAnswer<Result> {
  /** What your query returned. Undefined until it has. */
  readonly data: Result | undefined;
  readonly loading: boolean;
  readonly error: DataError | null;
  /** Show a change at once, while it's being saved. */
  preview: Live<unknown, Result>["preview"];
}

/** A function that gives the arguments, or "skip" to wait. */
type Asking<Ref> = keyof ArgsOf<Ref> extends never
  ? [args?: () => ArgsOf<Ref> | "skip" | undefined]
  : [args: () => ArgsOf<Ref> | "skip"];

/** What one of your query functions returns, up to date while the component is there. */
export function useQuery<Ref extends FunctionRef<"query">>(
  ref: Ref,
  ...[args]: Asking<Ref>
): LiveAnswer<ResultOf<Ref>> {
  const data = useData();
  const { answer, preview } = useAnswer<unknown, ResultOf<Ref>>(() => {
    const given = args?.();
    return given === "skip"
      ? null
      : (data.query(ref, ...([given] as Given<Ref>)) as Watchable<unknown, ResultOf<Ref>>);
  });
  return {
    get data() {
      return answer().data;
    },
    get error() {
      return answer().error;
    },
    get loading() {
      return answer().loading;
    },
    preview,
  };
}

export interface Runs<Ref> {
  /** Run it. Fails with a DataError, which `error` holds as well. */
  run(...args: Given<Ref>): Promise<ResultOf<Ref>>;
  readonly pending: boolean;
  readonly error: DataError | null;
}

function useRun<Ref extends FunctionRef>(ref: Ref): Runs<Ref> {
  const data = useData();
  const store = runStore(() => data, ref);
  const now = reading(store);
  return {
    get error() {
      return now().error;
    },
    get pending() {
      return now().pending;
    },
    run: store.run,
  };
}

/** One of your mutations, to run from a component. */
export const useMutation = <Ref extends FunctionRef<"mutation">>(ref: Ref): Runs<Ref> =>
  useRun(ref);

/** One of your actions, to run in the same way. */
export const useAction = <Ref extends FunctionRef<"action">>(ref: Ref): Runs<Ref> => useRun(ref);
