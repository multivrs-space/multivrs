// One login across different domains. Browsers keep each domain's cookies
// apart, so a site asks the main one who is signed in: the browser goes there
// and straight back, with a token that works once.
//
//   the other site   /api/auth/share             remembers what it asked
//   the main site    /api/auth/share?site=…      is this one of mine? who's here?
//   the other site   /api/auth/shared?token=…    signs them in

import type { Auth, Tokens } from "./client";
import { AuthError } from "./errors";
import { addressOf } from "./flow";
import { safePath } from "./shared";

/** What this browser asked the main site. Kept a while, so it asks once. */
export const ASKED = "mv_share";
const TEN_MINUTES = 600;

export interface SitesOptions {
  /**
   * On the main site: the other sites that share its login, such as
   * `["https://shop.example.net"]`. Each uses the same Auth app. Default:
   * MULTIVRS_AUTH_SITES, separated by commas.
   */
  sites?: string[];
  /**
   * On the other sites: where the main one is, such as `https://example.com`.
   * Default: MULTIVRS_AUTH_MAIN_SITE.
   */
  mainSite?: string;
}

function originFrom(value: string, name: string): string {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    // Said below.
  }
  throw new AuthError(
    "config",
    `${name} must be a site's address such as https://example.com, not "${value}".`,
  );
}

export function linkedSites(options: SitesOptions): { main?: string; sites: string[] } {
  const listed = options.sites ?? (process.env.MULTIVRS_AUTH_SITES ?? "").split(",");
  const main = options.mainSite ?? process.env.MULTIVRS_AUTH_MAIN_SITE;
  return {
    main: main?.trim() ? originFrom(main, "mainSite") : undefined,
    sites: listed.filter((site) => site.trim()).map((site) => originFrom(site, "sites")),
  };
}

export interface ShareReply {
  url: string;
  cookie?: { value: string; maxAge: number };
  tokens?: Tokens;
}

/** Whether to ask the main site before showing a sign-in form. */
export function shouldAsk(
  main: string | undefined,
  origin: string,
  params: URLSearchParams,
  asked?: string,
) {
  const deliberate = ["provider", "add", "fresh", "again", "hosted"].some((one) => params.has(one));
  return !!main && main !== origin && !deliberate && !asked;
}

export async function handleShare(
  auth: Auth,
  action: "share" | "shared",
  request: {
    origin: string;
    basePath: string;
    params: URLSearchParams;
    asked?: string;
    /** The visitor's own headers, so the session says whose browser it is. */
    headers: Headers;
    main?: string;
    sites: string[];
    /** Who is signed in here, for the main site. */
    who: () => Promise<{ userId: string; claims: Record<string, unknown> } | null>;
  },
): Promise<ShareReply | null> {
  const { origin, basePath, params, asked, main, sites } = request;
  const site = params.get("site");

  if (action === "share" && site) {
    // Only to a site the developer listed: the token signs someone in.
    if (!sites.includes(site)) return null;
    const back = new URL(`${basePath}/shared`, site);
    back.searchParams.set("state", params.get("state") ?? "");
    const who = await request.who();
    if (who && who.claims.guest !== true) {
      const made = await auth.users
        .createSignInToken(who.userId, { expiresInMinutes: 1 })
        .catch(() => null);
      if (made) back.searchParams.set("token", made.token);
    }
    return { url: back.toString() };
  }

  if (action === "share") {
    if (!main || main === origin) return null;
    const state = crypto.randomUUID();
    const returnTo = safePath(params.get("return_to"));
    const url = new URL(`${basePath}/share`, main);
    url.searchParams.set("site", origin);
    url.searchParams.set("state", state);
    const value = JSON.stringify({ state, returnTo, signIn: params.has("sign_in") });
    return { url: url.toString(), cookie: { value, maxAge: TEN_MINUTES } };
  }

  let sent: { state?: string; returnTo?: string; signIn?: boolean } = {};
  try {
    sent = JSON.parse(asked ?? "{}");
  } catch {
    // Not something this browser asked.
  }
  // Without this, a link could sign someone in to somebody else's account.
  if (!sent.state || sent.state !== params.get("state"))
    return { url: new URL("/", origin).toString() };
  const returnTo = safePath(sent.returnTo);
  const token = params.get("token");
  const visitor = {
    ip: addressOf(request.headers),
    userAgent: request.headers.get("user-agent") ?? undefined,
  };
  const tokens = token
    ? await auth.flow("token", { token }, visitor).then(
        (result) => result.tokens,
        () => undefined,
      )
    : undefined;
  if (tokens)
    return { url: new URL(returnTo, origin).toString(), cookie: { value: "", maxAge: 0 }, tokens };
  // Nobody there. Don't ask again for a while, and show the form if that's
  // where they were going.
  const next = new URL(sent.signIn ? `${basePath}/sign-in` : returnTo, origin);
  if (sent.signIn) next.searchParams.set("return_to", returnTo);
  return {
    url: next.toString(),
    cookie: { value: JSON.stringify({ asked: true }), maxAge: TEN_MINUTES },
  };
}
