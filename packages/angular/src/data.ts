// Your Multivrs Database from Angular, as the signed-in person.
//
//   provideMultivrs({ …, data: { url: "https://…", key: "pk_…" } })
//
//   // In a component:
//   data = injectData();
//   notes = injectLive(() => this.data.table("notes").order("id", "desc").limit(20));
//   messages = injectQuery(api.messages.list, () => ({ room: this.room() }));
//   send = injectMutation(api.messages.send);
//
//   @for (note of notes.rows(); track note.id) { … }

import { computed, DestroyRef, effect, inject, type Signal, untracked } from "@angular/core";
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
import { injectMultivrs, signalOf } from "./provide";

export * from "@multivrs/data";

/** A database client that acts as whoever is signed in (or as nobody). */
export function injectData(options?: Omit<DataOptions, "token">): Data {
  const multivrs = injectMultivrs();
  return options ? multivrs.database(options) : multivrs.data;
}

function injectAnswer<Row, All>(query: () => Watchable<Row, All> | null) {
  const store = answerStore<Row, All>();
  const answer = signalOf(store);
  // A server renders once, so it has nothing to keep up with.
  if (typeof window !== "undefined") {
    effect(() => {
      const asked = query();
      untracked(() => store.watch(asked));
    });
  }
  inject(DestroyRef).onDestroy(store.stop);
  return { answer, preview: store.preview };
}

export interface LiveRows<Row> {
  /** Null until the first rows arrive. */
  rows: Signal<Row[] | null>;
  error: Signal<DataError | null>;
  /** Show a change at once, while it's being saved. */
  preview: Live<Row>["preview"];
}

/**
 * Rows that stay up to date while the component is on the page. It asks again
 * when a signal the function reads changes; null watches nothing yet.
 */
export function injectLive<Row>(query: () => Watchable<Row> | null): LiveRows<Row> {
  const { answer, preview } = injectAnswer(query);
  return {
    error: computed(() => answer().error),
    preview,
    rows: computed(() => answer().data ?? null),
  };
}

export interface LiveList<Row> extends LiveRows<Row> {
  /** Show another page. */
  more(): void;
  hasMore: Signal<boolean>;
  /** While the first rows, or more of them, are on their way. */
  loading: Signal<boolean>;
}

/**
 * A long list that stays up to date and grows a page at a time, up to 1,000
 * rows: `const posts = injectList(() => data.documents("posts"), { size: 20 })`,
 * then `posts.more()`.
 */
export function injectList<Row>(
  query: () => Listable<Row> | null,
  options?: { size?: number },
): LiveList<Row> {
  const store = listStore<Row>(options);
  const now = signalOf(store);
  if (typeof window !== "undefined") {
    effect(() => {
      const asked = query();
      untracked(() => store.watch(asked));
    });
  }
  inject(DestroyRef).onDestroy(store.stop);
  return {
    error: computed(() => now().error),
    hasMore: computed(() => now().hasMore),
    loading: computed(() => now().loading),
    more: store.more,
    preview: store.preview,
    rows: computed(() => now().rows),
  };
}

export interface LiveAnswer<Result> {
  /** What your query returned. Undefined until it has. */
  data: Signal<Result | undefined>;
  loading: Signal<boolean>;
  error: Signal<DataError | null>;
  /** Show a change at once, while it's being saved. */
  preview: Live<unknown, Result>["preview"];
}

/** A function that gives the arguments, or "skip" to wait. */
type Asking<Ref> = keyof ArgsOf<Ref> extends never
  ? [args?: () => ArgsOf<Ref> | "skip" | undefined]
  : [args: () => ArgsOf<Ref> | "skip"];

/** What one of your query functions returns, up to date while the component is there. */
export function injectQuery<Ref extends FunctionRef<"query">>(
  ref: Ref,
  ...[args]: Asking<Ref>
): LiveAnswer<ResultOf<Ref>> {
  const data = injectData();
  const { answer, preview } = injectAnswer<unknown, ResultOf<Ref>>(() => {
    const given = args?.();
    return given === "skip"
      ? null
      : (data.query(ref, ...([given] as Given<Ref>)) as Watchable<unknown, ResultOf<Ref>>);
  });
  return {
    data: computed(() => answer().data),
    error: computed(() => answer().error),
    loading: computed(() => answer().loading),
    preview,
  };
}

export interface Runs<Ref> {
  /** Run it. Fails with a DataError, which `error` holds as well. */
  run(...args: Given<Ref>): Promise<ResultOf<Ref>>;
  pending: Signal<boolean>;
  error: Signal<DataError | null>;
}

function injectRun<Ref extends FunctionRef>(ref: Ref): Runs<Ref> {
  const data = injectData();
  const store = runStore(() => data, ref);
  const now = signalOf(store);
  return {
    error: computed(() => now().error),
    pending: computed(() => now().pending),
    run: store.run,
  };
}

/** One of your mutations, to run from a component. */
export const injectMutation = <Ref extends FunctionRef<"mutation">>(ref: Ref): Runs<Ref> =>
  injectRun(ref);

/** One of your actions, to run in the same way. */
export const injectAction = <Ref extends FunctionRef<"action">>(ref: Ref): Runs<Ref> =>
  injectRun(ref);
