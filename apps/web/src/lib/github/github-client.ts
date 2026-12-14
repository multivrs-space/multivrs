import "server-only";
import { auth } from "@/lib/auth";

const GITHUB_API = "https://api.github.com";

/** The signed-in user's GitHub OAuth token, or null when GitHub isn't linked. */
export async function githubAccessToken(
  headers: Headers,
): Promise<string | null> {
  try {
    const credentials = await auth.api.getAccessToken({
      body: { providerId: "github" },
      headers,
    });
    return credentials.accessToken ?? null;
  } catch {
    return null;
  }
}

/**
 * Call a GitHub REST path; GET unless `init` says otherwise. A null token makes
 * an unauthenticated request. A body is sent as JSON.
 */
export function githubFetch(
  path: string,
  token: string | null,
  init: { body?: unknown; method?: "DELETE" | "GET" | "PATCH" | "POST" } = {},
) {
  return fetch(`${GITHUB_API}${path}`, {
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "Multivrs-App",
      ...(init.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    method: init.method ?? "GET",
    cache: "no-store",
  });
}
