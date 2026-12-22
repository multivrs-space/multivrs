/**
 * Slugs taken by dashboard routes under /[username] (e.g. /[username]/new) or
 * by platform hostnames under the deployment domain (cname.<domain> is where
 * custom domains point, auth.<domain> holds every Auth app's address).
 */
export const RESERVED_PROJECT_SLUGS: ReadonlySet<string> = new Set([
  "new",
  "cname",
  "auth",
  "realtime",
]);

/** Names no project gets under the deployment domain, whatever its slug is. */
export const RESERVED_ADDRESSES: ReadonlySet<string> = new Set([
  ...RESERVED_PROJECT_SLUGS,
  "accounts",
  "admin",
  "api",
  "data",
  "db",
  "login",
  "mail",
  "smtp",
  "status",
  "support",
  "www",
]);

/**
 * Derive a URL-safe kebab-case slug from a project name.
 * Matches `SLUG_PATTERN` in the API contract (@multivrs/client).
 */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/g, "");
  return slug || "project";
}
