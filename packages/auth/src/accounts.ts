// Several accounts in one browser: the one in use has the usual cookies, and
// the others wait in a cookie of their own until someone switches to them.

import type { Auth, Tokens } from "./client";
import { AuthError } from "./errors";
import { decodeJwt } from "./jwt";
import { crossSite, stale } from "./shared";

/** Set while someone is signing in to one more account. */
export const ADDING = "mv_add";
/** The whole cookie has to stay well under a browser's 4 KB. */
const MOST = 4;

/** An account signed in here, though not the one in use. */
export interface OtherAccount {
  id: string;
  name: string | null;
  email: string | null;
}

export interface Kept extends OtherAccount {
  token: string;
}

export function readKept(value: string | null | undefined): Kept[] {
  try {
    const list = JSON.parse(value || "[]") as Kept[];
    return list.filter((one) => typeof one?.id === "string" && typeof one.token === "string");
  } catch {
    return [];
  }
}

/** The last ones used, newest first, with room for each. */
export function keep(list: Kept[], one: Kept): Kept[] {
  const short = (text: string | null) => text?.slice(0, 80) ?? null;
  const tidy = { ...one, name: short(one.name), email: short(one.email) };
  return [tidy, ...list.filter((other) => other.id !== one.id)].slice(0, MOST);
}

export const listed = (list: Kept[]): OtherAccount[] =>
  list.map(({ id, name, email }) => ({ id, name, email }));

/** The account in use, ready to be put aside. */
async function current(auth: Auth, access?: string, refresh?: string): Promise<Kept | null> {
  if (!refresh) return null;
  let token = refresh;
  let live = access;
  if (!live || stale(live)) {
    const tokens = await auth.refresh(refresh);
    live = tokens.accessToken;
    token = tokens.refreshToken ?? refresh;
  }
  const profile = await auth.profile(live);
  // A guest has no account to come back to.
  if (profile.isGuest) return null;
  return { id: profile.id, name: profile.name ?? profile.username, email: profile.email, token };
}

/** What to keep once someone has signed in. */
export async function keptAfterSignIn(
  auth: Auth,
  now: Tokens,
  before: { access?: string; refresh?: string; kept: Kept[]; adding: boolean },
): Promise<Kept[]> {
  const id = String(decodeJwt(now.accessToken).claims.sub);
  let list = before.kept;
  if (before.adding) {
    // Ended elsewhere, then: nothing to put aside.
    const old = await current(auth, before.access, before.refresh).catch(() => null);
    if (old) list = keep(list, old);
  }
  return list.filter((one) => one.id !== id);
}

/** Make another account the one in use. */
export async function switchAccount(
  auth: Auth,
  id: string,
  before: { access?: string; refresh?: string; kept: Kept[] },
): Promise<{ tokens?: Tokens; kept: Kept[] }> {
  const wanted = before.kept.find((one) => one.id === id);
  const rest = before.kept.filter((one) => one.id !== id);
  if (!wanted) return { kept: rest };
  let tokens: Tokens;
  try {
    tokens = await auth.refresh(wanted.token);
  } catch (error) {
    // Signed out elsewhere, or not used for too long.
    if (error instanceof AuthError && error.status && error.status < 500) return { kept: rest };
    throw error;
  }
  const old = await current(auth, before.access, before.refresh).catch(() => null);
  return { tokens, kept: old ? keep(rest, old) : rest };
}

/** The `/accounts` route: which others there are, and switching to one. */
export async function handleAccounts(
  auth: Auth,
  request: Request,
  origin: string,
  before: { access?: string; refresh?: string; kept: Kept[] },
): Promise<{ status: number; body: string; tokens?: Tokens; kept?: Kept[] }> {
  const from = request.headers.get("origin");
  if (crossSite(request.headers) || (from && from !== origin)) return { status: 403, body: "{}" };
  if (request.method !== "POST")
    return { status: 200, body: JSON.stringify({ accounts: listed(before.kept) }) };
  // Another site's form can't leave this header out and still look like ours.
  if (!from) return { status: 403, body: "{}" };
  const id = new URL(request.url).searchParams.get("switch") ?? "";
  const { tokens, kept } = await switchAccount(auth, id, before);
  return { status: 200, body: JSON.stringify({ switched: !!tokens }), tokens, kept };
}
