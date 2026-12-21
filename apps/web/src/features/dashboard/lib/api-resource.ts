"use client";

import { useCallback, useEffect, useState } from "react";
import { readableError } from "@/lib/api/request.client";

interface ErrorBody {
  error?: { message?: string; details?: { message?: string }[] };
}

/** Call the dashboard's API; failures carry the API's own message. */
export async function apiRequest<T>(
  path: string,
  fallback: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(path, {
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers:
      init.body === undefined
        ? undefined
        : { "content-type": "application/json" },
    method: init.method ?? "GET",
    signal: init.signal,
  });
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return body as T;
  const error = (body as ErrorBody | null)?.error;
  // What was wrong with the form, when that was it.
  const message =
    (Array.isArray(error?.details) ? error.details[0]?.message : undefined) ??
    error?.message;
  throw new Error(
    message && message !== "Internal server error" ? message : fallback,
  );
}

/**
 * Load from the API and again when `path` changes. The last answer stays up
 * while the next loads, and a slow old answer never replaces a newer one.
 */
export function useApiResource<T>(path: string, fallback: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [round, setRound] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` reloads.
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    apiRequest<T>(path, fallback, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        setData(next);
        setError(null);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setError(readableError(failure, fallback));
        setLoading(false);
      });
    return () => controller.abort();
  }, [path, fallback, round]);

  const reload = useCallback(() => setRound((value) => value + 1), []);
  return { data, error, loading, reload };
}
