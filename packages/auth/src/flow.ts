// The server half of <SignIn /> and <SignUp />: the form on the app's own page
// posts to the app's own /api/auth/flow, which asks Auth with the secret key
// and keeps the tokens in the app's own HttpOnly cookies.

import type { Auth, FlowResult, FlowStep, Provider, Tokens, Visitor } from "./client";
import { AuthError } from "./errors";
import { decodeJwt } from "./jwt";
import { asSignUp, HOSTED, SIGN_IN_PAGE } from "./pages";
import { crossSite, NO_STORE, safePath } from "./shared";

/** Why a provider such as Google didn't work, for the form to show once. */
export const NOTICE = "mv_notice";

/** When Auth itself couldn't be reached. */
export const TRY_AGAIN = "Sign-in isn't working right now. Try again in a moment.";
/** What's left of a sign-in that came back from a provider, for the form. */
export const NEXT = "mv_next";
/** This browser's mark, so a link in an email knows who asked for it. */
export const BROWSER = "mv_browser";
export const ONE_DAY = 60 * 60 * 24;

/** Steps whose email can have a link in it. */
const SENDS_LINKS: ReadonlySet<string> = new Set(["code", "sign-up", "email/resend"]);

// Not `arrive`: that one is the callback's, which holds its proof.
const STEPS: Record<Exclude<FlowStep, "arrive">, readonly string[]> = {
  password: ["identifier", "password", "proof"],
  code: ["email", "proof"],
  "code/verify": ["email", "code"],
  "second-factor": ["step", "code", "backup"],
  "second-factor/start": ["step"],
  "second-factor/confirm": ["step", "code"],
  "provider/email": ["step", "email"],
  "provider/verify": ["step", "email", "code"],
  link: ["token"],
  "link/open": ["token"],
  "passkey/start": [],
  "passkey/finish": ["step", "credential"],
  "sign-up": ["email", "password", "name", "username", "accepts_terms", "proof"],
  "email/verify": ["email", "code"],
  "email/resend": ["email"],
  forgot: ["email", "proof"],
  reset: ["email", "code", "password"],
  waitlist: ["email", "proof"],
  terms: ["step"],
  guest: ["proof"],
  token: ["token"],
  google: ["credential"],
};

const answer = (body: unknown, status = 200) => ({ body: JSON.stringify(body), status });

function refusal(error: unknown) {
  if (error instanceof AuthError && error.status && error.status < 500 && error.status !== 401)
    return answer({ error: { code: error.code, message: error.message } }, error.status);
  // The app's own setup, or Auth itself. The visitor can't fix it; whoever
  // runs the app needs to know which.
  // biome-ignore lint/suspicious/noConsole: the app's server log is where they will look.
  console.error("Multivrs Auth:", error instanceof Error ? error.message : error);
  return answer({ error: { code: "unavailable", message: TRY_AGAIN } }, 503);
}

/**
 * The visitor's address: the last entry a proxy added, since anything before
 * it came from the visitor. Auth limits guessing by it.
 */
export function addressOf(headers: Headers): string | undefined {
  const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || headers.get("cf-connecting-ip") || headers.get("x-real-ip") || undefined;
}

export interface FlowReply {
  body: string;
  status: number;
  headers: Record<string, string>;
  /** Set when they're signed in: save them as cookies. */
  tokens?: Tokens;
  /** The notice and what's next have been read: delete their cookies. */
  noticeRead?: boolean;
  /** This browser's new mark: save it as a cookie. */
  browser?: string;
}

/** What the browser's cookies said. */
export interface FlowCookies {
  notice?: string;
  next?: string;
  browser?: string;
  /** Their refresh token, so a guest who signs up keeps what they have. */
  session?: string;
}

function nextFrom(value: string | undefined): FlowResult | null {
  try {
    return JSON.parse(value ?? "null");
  } catch {
    return null;
  }
}

/** Finish a sign-in that came back from a provider, or say what's left of it. */
export async function arrive(
  auth: Auth,
  params: URLSearchParams,
  verifier: string,
  visitor: Visitor,
): Promise<(FlowResult & { tokens?: Tokens }) | null> {
  const step = params.get("step");
  if (step) return auth.flow("arrive", { step, code_verifier: verifier }, visitor);
  return params.get("outcome") === "waiting" ? { status: "waiting" } : null;
}

/** The visitor behind a request, as Auth wants to hear about them. */
export function visitorOf(request: Request): Visitor {
  return {
    ip: addressOf(request.headers),
    userAgent: request.headers.get("user-agent") ?? undefined,
  };
}

/** Answer the form. `origin` is the address in the browser's address bar. */
export async function handleFlow(
  auth: Auth,
  request: Request,
  origin: string,
  cookies: FlowCookies,
  /** The body, where the framework has already read it. */
  read?: unknown,
): Promise<FlowReply> {
  const reply = (made: { body: string; status: number }, more: Partial<FlowReply> = {}) => ({
    ...made,
    headers: NO_STORE,
    ...more,
  });
  // Only this site's own pages: another site mustn't sign people in to an
  // account it chose, or guess passwords through theirs.
  const from = request.headers.get("origin");
  if (crossSite(request.headers) || (from && from !== origin))
    return reply(answer({ error: { code: "forbidden", message: "Forbidden" } }, 403));

  if (request.method !== "POST") {
    const query = new URL(request.url).searchParams;
    try {
      if (query.has("challenge")) return reply(answer(await auth.challenge()));
      const options = await auth.flowOptions(
        query.get("language") ?? undefined,
        query.get("invite") ?? undefined,
        origin,
      );
      const { notice, next } = cookies;
      return reply(answer({ ...options, notice: notice ?? null, next: nextFrom(next) }), {
        // Asked only for the words, so the form still has these to show.
        noticeRead: (!!notice || !!next) && !query.has("words"),
      });
    } catch (error) {
      return reply(refusal(error));
    }
  }

  const asked = new URL(request.url).searchParams;
  const step = asked.get("step") ?? "";
  const fields = Object.hasOwn(STEPS, step) ? STEPS[step as keyof typeof STEPS] : undefined;
  // A plain form can't send JSON, so this also keeps other sites out.
  const json = request.headers.get("content-type")?.toLowerCase().startsWith("application/json");
  let sent: unknown = read;
  if (typeof sent === "string" || sent === undefined) {
    try {
      sent = JSON.parse(typeof sent === "string" ? sent : await request.text());
    } catch {
      sent = undefined;
    }
  }
  if (!fields || !json || !sent || typeof sent !== "object")
    return reply(answer({ error: { code: "bad_request", message: "Bad request" } }, 400));
  const body = Object.fromEntries(
    Object.entries(sent).filter(([name, value]) => fields.includes(name) && value !== undefined),
  );
  const marked = SENDS_LINKS.has(step) && !cookies.browser;
  const browser = marked ? crypto.randomUUID() : cookies.browser;
  try {
    const { tokens, ...result } = await auth.flow(step as FlowStep, body, {
      ...visitorOf(request),
      origin,
      session: cookies.session,
      browser,
      returnTo: headerPath(asked.get("return_to")),
      language: asked.get("language") ?? undefined,
    });
    return reply(answer(result), { tokens, browser: marked ? browser : undefined });
  } catch (error) {
    return reply(refusal(error));
  }
}

/** A path as a header can carry it. */
export function headerPath(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  const { pathname, search } = new URL(safePath(path), "https://site.invalid");
  return `${pathname}${search}`;
}

// ------------------------------------------------------------ the app's own pages

export interface SignInPages {
  /**
   * The page of yours with <SignIn /> on it, such as `/sign-in`. People who
   * need to sign in are sent there. Default: MULTIVRS_AUTH_SIGN_IN_URL, or
   * `/sign-in`. `hosted` is the page Multivrs makes for you, for an app with
   * none of its own.
   */
  signInUrl?: string;
  /** The one with <SignUp />. Default: MULTIVRS_AUTH_SIGN_UP_URL, or `signInUrl`, opened as sign-up. */
  signUpUrl?: string;
}

/** The app's sign-in and sign-up paths, unless it uses the page we host. */
export function ownPages(options: SignInPages): { signIn?: string; signUp?: string } {
  const own = (value: string | undefined, name: string) => {
    const path = value?.trim();
    if (!path || path === HOSTED) return undefined;
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\"))
      throw new AuthError("config", `${name} must be a path on your site such as /sign-in.`);
    return path;
  };
  // An empty variable is one nobody filled in.
  const chosen = (option: string | undefined, variable: string | undefined) =>
    option?.trim() || variable?.trim() || undefined;
  const signIn = own(
    chosen(options.signInUrl, process.env.MULTIVRS_AUTH_SIGN_IN_URL) ?? SIGN_IN_PAGE,
    "signInUrl",
  );
  const signUp = chosen(options.signUpUrl, process.env.MULTIVRS_AUTH_SIGN_UP_URL);
  return { signIn, signUp: signUp ? own(signUp, "signUpUrl") : signIn && asSignUp(signIn) };
}

/** Why someone already signed in is signing in: one more account, or to prove it's them. */
export type Why = "add_account" | "fresh";

/** One of the app's own pages, knowing where to go afterwards. */
export function pageUrl(page: string, origin: string, returnTo?: string, why?: Why): string {
  const url = new URL(page, origin);
  if (why) url.searchParams.set(why, "1");
  if (returnTo && returnTo !== "/") url.searchParams.set("return_to", returnTo);
  return url.toString();
}

/** The provider whose button they pressed, if they did. */
export function providerOf(params: URLSearchParams): Provider | undefined {
  const name = params.get("provider");
  return name && /^[a-z0-9_-]{1,60}$/.test(name) ? name : undefined;
}

/**
 * Whether to go to Auth even though the app has its own page: to finish a
 * sign-in that began there on another device.
 */
export function startedAgain(params: URLSearchParams): boolean {
  return params.has("again");
}

/** A guest about to leave for another page takes this along, to come back as themselves. */
export async function guestTokenFor(
  auth: Auth,
  access: string | undefined,
  refresh: string | undefined,
): Promise<string | undefined> {
  if (!access || !refresh) return undefined;
  try {
    if (decodeJwt(access).claims.guest !== true) return undefined;
    return await auth.holdGuest(refresh);
  } catch {
    // They can still sign in, as someone new.
    return undefined;
  }
}
