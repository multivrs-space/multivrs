"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Data } from "./index";
import { firstPages, type Listable, type Live, type Watchable } from "./live";
import type { FunctionRef, Given, ResultOf } from "./references";
import type { DataError } from "./shared";

type Preview<All> = Live<unknown, All>["preview"];

/** What a query answers now; `answer` is null until it has. */
function useAnswer<Row, All>(query: Watchable<Row, All> | null) {
  const key = query?.key ?? null;
  const [state, setState] = useState<{
    key: string | null;
    answer: { is: All } | null;
    error: DataError | null;
  }>({ answer: null, error: null, key });
  // A query is made anew on every render; only its key says if it changed.
  const latest = useRef(query);
  latest.current = query;
  const live = useRef<Live<Row, All> | null>(null);

  useEffect(() => {
    if (key === null || !latest.current) return;
    const watching = latest.current.live(
      (is) => setState({ answer: { is }, error: null, key }),
      (error) => setState({ answer: null, error, key }),
    );
    live.current = watching;
    return () => {
      live.current = null;
      watching.stop();
    };
  }, [key]);

  const preview = useCallback<Preview<All>>(
    (saving, change) => live.current?.preview(saving, change) ?? saving,
    [],
  );
  const current = state.key === key;
  return {
    answer: current ? state.answer : null,
    error: current ? state.error : null,
    preview,
  };
}

export interface LiveResult<Row> {
  /** Null until the first rows arrive. */
  rows: Row[] | null;
  error: DataError | null;
  /** Show a change at once, while it's being saved. */
  preview: Preview<Row[]>;
}

/**
 * Rows that stay up to date while the component is on the page. Pass null to
 * watch nothing yet.
 *
 *     const { rows } = useLive(data.documents("notes").order("_createdAt", "desc"));
 */
export function useLive<Row>(query: Watchable<Row> | null): LiveResult<Row> {
  const { answer, error, preview } = useAnswer(query);
  return { error, preview, rows: answer?.is ?? null };
}

export interface ListResult<Row> extends LiveResult<Row> {
  /** Show another page. */
  more(): void;
  hasMore: boolean;
  /** While the first rows, or more of them, are on their way. */
  loading: boolean;
}

/**
 * A long list that stays up to date and grows a page at a time, up to 1,000
 * rows.
 *
 *     const { rows, more, hasMore } = useList(data.documents("posts"), { size: 20 });
 */
export function useList<Row>(
  query: Listable<Row> | null,
  { size = 20 }: { size?: number } = {},
): ListResult<Row> {
  const key = query?.key ?? null;
  const [asked, setAsked] = useState({ key, pages: 1 });
  const pages = asked.key === key ? asked.pages : 1;
  const list = query && firstPages(query, size, pages);
  const { answer, error, preview } = useAnswer(list?.query ?? null);
  // What was there stays while there's more on the way.
  const last = useRef<{ key: string | null; now: { rows: Row[]; hasMore: boolean } } | null>(null);
  if (list && answer) last.current = { key, now: list.split(answer.is) };
  const now = last.current?.key === key ? last.current.now : null;
  return {
    error,
    hasMore: now?.hasMore ?? false,
    loading: Boolean(query) && !answer && !error,
    more: useCallback(
      () => setAsked((was) => ({ key, pages: (was.key === key ? was.pages : 1) + 1 })),
      [key],
    ),
    preview,
    rows: now?.rows ?? null,
  };
}

export interface QueryResult<Result> {
  /** What your query returned. Undefined until it has. */
  data: Result | undefined;
  loading: boolean;
  error: DataError | null;
  /** Show a change at once, while it's being saved. */
  preview: Preview<Result>;
}

/**
 * One of your query functions, up to date while the component is on the page.
 * Pass "skip" instead of its arguments to wait.
 */
export function useQueryOf<Ref extends FunctionRef<"query">>(
  data: Data,
  ref: Ref,
  ...[args]: Given<Ref> | [args: "skip"]
): QueryResult<ResultOf<Ref>> {
  const query = args === "skip" ? null : data.query(ref, ...([args] as Given<Ref>));
  const { answer, error, preview } = useAnswer(query);
  return { data: answer?.is, error, loading: Boolean(query) && !answer && !error, preview };
}

export interface RunResult<Ref> {
  /** Run it. Fails with a DataError, which `error` holds as well. */
  run(...args: Given<Ref>): Promise<ResultOf<Ref>>;
  /** While at least one is under way. */
  pending: boolean;
  error: DataError | null;
}

/** One of your mutations or actions, to run from a component. */
export function useRunOf<Ref extends FunctionRef<"mutation" | "action">>(
  data: Data,
  ref: Ref,
): RunResult<Ref> {
  const [running, setRunning] = useState(0);
  const [error, setError] = useState<DataError | null>(null);
  const latest = useRef({ data, ref });
  latest.current = { data, ref };
  const run = useCallback(async (...args: Given<Ref>) => {
    setRunning((now) => now + 1);
    setError(null);
    try {
      return await latest.current.data.run(latest.current.ref, ...args);
    } catch (thrown) {
      setError(thrown as DataError);
      throw thrown;
    } finally {
      setRunning((now) => now - 1);
    }
  }, []);
  return { error, pending: running > 0, run };
}
