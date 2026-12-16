"use client";

import { useCallback, useEffect, useState } from "react";

/** The JSON body, or the API's own error message. */
export async function readJson<T>(
  response: Response,
  fallback: string,
): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  throw new Error(body?.error?.message ?? fallback);
}

/** Load a database API resource, and load it again on demand or when `url` changes. */
export function useDatabaseResource<T>(url: string, fallback: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await readJson<T>(await fetch(url), fallback));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : fallback);
    } finally {
      setLoading(false);
    }
  }, [url, fallback]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, loading, reload };
}
