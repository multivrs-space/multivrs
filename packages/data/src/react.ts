"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Live, Watchable } from "./live";
import type { DataError } from "./shared";

export interface LiveResult<Row> {
  /** Null until the first rows arrive. */
  rows: Row[] | null;
  error: DataError | null;
  /** Show a change at once, while it's being saved. */
  preview: Live<Row>["preview"];
}

/**
 * Rows that stay up to date while the component is on the page. Pass null to
 * watch nothing yet.
 *
 *     const { rows } = useLive(data.documents("notes").order("_createdAt", "desc"));
 */
export function useLive<Row>(query: Watchable<Row> | null): LiveResult<Row> {
  const key = query?.key ?? null;
  const [state, setState] = useState<{
    key: string | null;
    rows: Row[] | null;
    error: DataError | null;
  }>({ error: null, key, rows: null });
  // A query is made anew on every render; only its key says if it changed.
  const latest = useRef(query);
  latest.current = query;
  const live = useRef<Live<Row> | null>(null);

  useEffect(() => {
    if (key === null || !latest.current) return;
    const watching = latest.current.live(
      (rows) => setState({ error: null, key, rows }),
      (error) => setState({ error, key, rows: null }),
    );
    live.current = watching;
    return () => {
      live.current = null;
      watching.stop();
    };
  }, [key]);

  const preview = useCallback<Live<Row>["preview"]>(
    (saving, change) => live.current?.preview(saving, change) ?? saving,
    [],
  );
  const current = state.key === key;
  return {
    error: current ? state.error : null,
    preview,
    rows: current ? state.rows : null,
  };
}
