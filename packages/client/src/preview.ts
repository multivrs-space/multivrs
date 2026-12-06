import { runtimeOriginKey } from "./runtime-worker";

/**
 * Deploy-time screenshots. After a deployment goes live, the build worker
 * opens it in a headless browser and stores one image for the dashboard. The
 * browser carries a cookie signed for that deployment, so the serve Worker
 * serves it normally but never counts it as traffic or bills it. A cookie and
 * not a header: it goes only to the deployment's own host, where a header
 * would also reach font and script hosts and fail their CORS checks.
 */

export const PREVIEW_COOKIE = "__multivrs_preview";
/** Where a deployment's screenshot lives in the artifacts bucket. */
export const previewObjectKey = (deploymentId: string) => `previews/${deploymentId}.jpg`;

/** Signed per deployment; distinct from the runtime origin key it can read. */
export function previewToken(secret: string, deploymentId: string): Promise<string> {
  return runtimeOriginKey(secret, `preview:${deploymentId}`);
}
