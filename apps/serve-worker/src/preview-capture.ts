import { PREVIEW_COOKIE, previewToken } from "@multivrs/client/preview";
import type { Env } from "./types";

/**
 * The dashboard's screenshot browser, recognised by a cookie signed for this
 * deployment. Its requests get an environment with analytics and usage off,
 * and the cookie is removed before anything reaches the customer's code.
 */
export async function previewCapture(
  request: Request,
  env: Env,
  deploymentId: string,
): Promise<{ request: Request; env: Env } | null> {
  if (!env.RUNTIME_ORIGIN_SECRET) return null;
  const prefix = `${PREVIEW_COOKIE}=`;
  const cookies = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter(Boolean);
  const presented = cookies.find((cookie) => cookie.startsWith(prefix))?.slice(prefix.length);
  if (!presented) return null;
  const expected = await previewToken(env.RUNTIME_ORIGIN_SECRET, deploymentId);
  if (presented !== expected) return null;
  const headers = new Headers(request.headers);
  const others = cookies.filter((cookie) => !cookie.startsWith(prefix));
  if (others.length) headers.set("cookie", others.join("; "));
  else headers.delete("cookie");
  return {
    request: new Request(request, { headers }),
    env: { ...env, ANALYTICS: undefined, USAGE_ANALYTICS: undefined },
  };
}
