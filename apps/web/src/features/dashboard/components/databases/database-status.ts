import type { DashboardDatabase } from "@/features/dashboard/types/database.types";

export const DATABASE_STATUS = {
  ready: { label: "Ready", tone: "ready" },
  restoring: { label: "Restoring", tone: "building" },
  moving: { label: "Moving", tone: "building" },
  paused: { label: "Paused", tone: "queued" },
  error: { label: "Error", tone: "error" },
} as const satisfies Record<
  DashboardDatabase["status"],
  { label: string; tone: string }
>;

/** Post to a database's API, or throw the API's own message. */
export async function databaseRequest<T>(
  path: string,
  fallback: string,
  body: unknown = {},
): Promise<T> {
  const response = await fetch(`/api/databases/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.ok) return (await response.json()) as T;
  const failure = (await response.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  throw new Error(failure?.error?.message ?? fallback);
}
