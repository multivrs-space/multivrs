import "server-only";
import {
  ConfigurationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@multivrs/error-utils";
import { logWarning } from "@/lib/services/logger.service";

/**
 * The Multivrs Auth service's admin API. It trusts the dashboard completely,
 * so nothing may call this without checking the person's access first: go
 * through auth-app.service.
 */
function connection() {
  const url = process.env.MULTIVRS_AUTH_API_URL?.trim().replace(/\/+$/, "");
  const token = process.env.MULTIVRS_AUTH_ADMIN_TOKEN?.trim();
  return url && token ? { token, url } : null;
}

/** False where no Auth service is set up, e.g. a fresh environment. */
export function authServiceConfigured(): boolean {
  return connection() !== null;
}

interface AdminRequest {
  /** Who is asking, for the app's log. */
  actor: string;
  method?: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  /** How long to wait, for the few that take longer than most. */
  seconds?: number;
}

export async function authAdmin<T>(
  path: string,
  request: AdminRequest,
): Promise<T> {
  const response = await authAdminResponse(path, request);
  return response.status === 204
    ? (undefined as T)
    : ((await response.json().catch(() => null)) as T);
}

/** The same, for an answer that isn't JSON. */
export async function authAdminResponse(
  path: string,
  { actor, method = "GET", body, query, seconds = 10 }: AdminRequest,
): Promise<Response> {
  const service = connection();
  if (!service) throw new ConfigurationError("Auth isn't available here yet");
  const url = new URL(`${service.url}/admin${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  let response: Response;
  try {
    response = await fetch(url, {
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      headers: {
        authorization: `Bearer ${service.token}`,
        "x-multivrs-actor": actor,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      method,
      signal: AbortSignal.timeout(seconds * 1000),
    });
  } catch {
    throw new ConfigurationError("Auth didn't answer. Try again in a moment.");
  }
  if (response.ok) return response;
  const result: unknown = await response.json().catch(() => null);

  const error = (
    result as { error?: { code?: string; message?: string } } | null
  )?.error;
  if (response.status === 404) throw new NotFoundError("Not found");
  if (response.status === 400 && error?.message) {
    throw error.code === "slug_taken"
      ? new ConflictError(error.message)
      : new ValidationError(error.message);
  }
  // A refused token or a fault in the service is ours, not the customer's.
  logWarning(
    "auth_apps.admin_request_failed",
    new Error(`${method} ${response.status} ${error?.code ?? ""}`),
  );
  throw new ConfigurationError("Auth didn't answer. Try again in a moment.");
}
