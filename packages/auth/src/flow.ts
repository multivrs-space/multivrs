// The server half of <SignIn /> and <SignUp />: the form on the app's own page
// posts to the app's own /api/auth/flow, which asks Auth with the secret key
// and keeps the tokens in the app's own HttpOnly cookies.

import type { Auth, FlowStep, Provider, Tokens } from "./client";
import { AuthError } from "./errors";
import { decodeJwt } from "./jwt";
import { crossSite, NO_STORE } from "./shared";

/** Why a provider such as Google didn't work, for the form to show once. */
export const NOTICE = "mv_notice";

const STEPS: Record<FlowStep, readonly string[]> = {
  password: ["identifier", "password", "proof"],
  code: ["email", "proof"],
  "code/verify": ["email", "code"],
  "second-factor": ["step", "code", "backup"],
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
  const message = "Sign-in isn't working right now. Try again in a moment.";
  return answer({ error: { code: "unavailable", message } }, 503);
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
  /** The notice has been read: delete its cookie. */
  noticeRead?: boolean;
}

/** Answer the form. `origin` is the address in the browser's address bar. */
export async function handleFlow(
  auth: Auth,
  request: Request,
  origin: string,
  notice: string | undefined,
  /** The body, where the framework has already read it. */
  read?: unknown,
  /** Their refresh token, so a guest who signs up keeps what they have. */
  session?: string,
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
      const options = await auth.flowOptions(query.get("language") ?? undefined);
      return reply(answer({ ...options, notice: notice ?? null }), {
        // Asked only for the words, so the form still has its notice to show.
        noticeRead: !!notice && !query.has("words"),
      });
    } catch (error) {
      return reply(refusal(error));
    }
  }

  const asked = new URL(request.url).searchParams;
  const step = asked.get("step") ?? "";
  const fields = Object.hasOwn(STEPS, step) ? STEPS[step as FlowStep] : undefined;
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
  try {
    const { tokens, ...result } = await auth.flow(step as FlowStep, body, {
      ip: addressOf(request.headers),
      userAgent: request.headers.get("user-agent") ?? undefined,
      session,
      language: asked.get("language") ?? undefined,
    });
    return reply(answer(result), { tokens });
  } catch (error) {
    return reply(refusal(error));
  }
}

// ------------------------------------------------------------ the app's own pages

export interface SignInPages {
  /**
   * The page of yours with <SignIn /> on it, such as `/sign-in`. People who
   * need to sign in are sent there. Default: MULTIVRS_AUTH_SIGN_IN_URL, or
   * the page Multivrs hosts for you.
   */
  signInUrl?: string;
  /** The one with <SignUp />. Default: MULTIVRS_AUTH_SIGN_UP_URL, or `signInUrl`. */
  signUpUrl?: string;
}

/** The app's sign-in and sign-up paths, when it has its own. */
export function ownPages(options: SignInPages): { signIn?: string; signUp?: string } {
  const own = (value: string | undefined, name: string) => {
    const path = value?.trim();
    if (!path) return undefined;
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\"))
      throw new AuthError("config", `${name} must be a path on your site such as /sign-in.`);
    return path;
  };
  const signIn = own(options.signInUrl ?? process.env.MULTIVRS_AUTH_SIGN_IN_URL, "signInUrl");
  const signUp = own(options.signUpUrl ?? process.env.MULTIVRS_AUTH_SIGN_UP_URL, "signUpUrl");
  return { signIn, signUp: signUp ?? signIn };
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
 * Whether to go to the page Multivrs hosts even though the app has its own:
 * setting up two-factor happens there, and so does finishing a sign-in whose
 * emailed link was opened on another device.
 */
export function wantsHosted(params: URLSearchParams): boolean {
  return params.has("hosted") || params.has("again");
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
