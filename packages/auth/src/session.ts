// Who is signed in, kept in step with Auth. Two ways to do it, with the same
// shape, so the hooks don't care which one the app uses:
//
// - ServerSession: the app has a server (swift-rust, Next.js, Express, Hono,
//   Bun) with the Multivrs sign-in routes. Tokens stay in its HttpOnly
//   cookies; the browser asks the server's /session route.
// - BrowserSession: a single-page app with no server of its own. The browser
//   signs in with PKCE and keeps the refresh token, which Auth swaps for a new
//   one on every use.

import { keptAfterSignIn, listed, type OtherAccount, readKept, switchAccount } from "./accounts";
import {
  Auth,
  type FlowOptions,
  type FlowResult,
  type FlowStep,
  type Profile,
  type Provider,
  type ProviderButton,
  type Tokens,
} from "./client";
import { AuthError } from "./errors";
import { type ActiveOrganization, decodeJwt } from "./jwt";
import { asSignUp, HOSTED, SIGN_IN_PAGE } from "./pages";
import { type Challenge, solveChallenge } from "./proof";

export type {
  ActiveOrganization,
  FlowOptions,
  FlowResult,
  FlowStep,
  OtherAccount,
  Profile,
  Provider,
  ProviderButton,
};

export interface SessionState {
  /** False until the first check is done. Render nothing auth-related before. */
  isLoaded: boolean;
  isSignedIn: boolean;
  /** Signed in as a guest: a real user id, and no account yet. */
  isGuest: boolean;
  userId: string | null;
  sessionId: string | null;
  /** The signed-in person's public profile. */
  user: Profile | null;
  /** The organization they're working in, and what they can do there. */
  organization: ActiveOrganization | null;
  /** Which of your people it really is, while they're signed in as this user. */
  actor: string | null;
  /** Why the last sign-in failed, such as "access_denied". */
  error: string | null;
}

export interface SignInOptions {
  /** Where to land afterwards. Default: the page they're on. */
  returnTo?: string;
  /** Sign in to one more account, keeping this one a click away. */
  addAccount?: boolean;
  /** Sign in again, to prove it's them before something that matters. */
  fresh?: boolean;
}

export interface TokenOptions {
  /** One of your app's token templates, for a token another service accepts. */
  template?: string;
}

export interface SignOutOptions {
  /** Where to go afterwards. A server app goes where its own setting says. */
  redirectTo?: string;
}

/** What a form should offer, and what went wrong on the way back to it. */
export interface FormOptions extends FlowOptions {
  /** Why a provider such as Google didn't work, once. */
  notice: string | null;
  /** What's left of a sign-in that came back from a provider, once. */
  next: FlowResult | null;
}

/** What `<SignIn />` needs to do its work. */
export interface FormActions {
  options(invite?: string): Promise<FormOptions>;
  /**
   * One step. When it signs them in, the session is ready by the time it
   * returns. A link in an email it sends goes on to `returnTo`.
   */
  step(step: FlowStep, body: Record<string, unknown>, returnTo?: string): Promise<FlowResult>;
  /** Leave for a provider such as Google, landing on `returnTo`, or back here if it fails. */
  provider(provider: Provider, returnTo: string): Promise<void>;
}

export interface SessionSource {
  form: FormActions;
  /** The language for words from Auth, such as `fr`. */
  language: string | undefined;
  state(): SessionState;
  subscribe(listener: () => void): () => void;
  /** Check who is signed in (and finish a sign-in on the way back). */
  load(): Promise<void>;
  /** A fresh access token for Multivrs APIs, or null when signed out. */
  getToken(options?: TokenOptions): Promise<string | null>;
  /**
   * Get a new token now, for a change the one they have can't know of. When it
   * moves them to another organization, a page from a server loads again.
   */
  update(): Promise<void>;
  /** The form's words in `language`, by the English. */
  phrases(): Promise<Record<string, string>>;
  /** Their own account, for `<UserProfile />`. */
  account<T>(path: string, body?: Record<string, unknown>): Promise<T>;
  /** Other accounts signed in here. */
  accounts(): Promise<OtherAccount[]>;
  switchTo(id: string): Promise<void>;
  signIn(options?: SignInOptions & { signUp?: boolean }): Promise<void>;
  signOut(options?: SignOutOptions): Promise<void>;
  /** Open the account page Auth hosts, where they change their own details. */
  openAccount(): Promise<void>;
}

/** What the session needs from the browser; swapped out in tests. */
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface Platform {
  fetch: FetchLike;
  location: { href: string; assign(url: string): void };
  replaceUrl(url: string): void;
  local: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  pending: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Run one thing at a time across this site's tabs. */
  exclusive<T>(name: string, task: () => Promise<T>): Promise<T>;
  onStorage(listener: (key: string | null) => void): () => void;
  submitPost(url: string): void;
}

export function browserPlatform(): Platform {
  return {
    fetch: (input, init) => fetch(input, init),
    location: {
      get href() {
        return window.location.href;
      },
      assign: (url) => window.location.assign(url),
    },
    replaceUrl: (url) => window.history.replaceState(window.history.state, "", url),
    // Read when used, so rendering on a server never touches them.
    get local() {
      return window.localStorage;
    },
    get pending() {
      return window.sessionStorage;
    },
    exclusive: <T>(name: string, task: () => Promise<T>) =>
      navigator.locks ? (navigator.locks.request(name, task) as Promise<T>) : task(),
    onStorage(listener) {
      const handle = (event: StorageEvent) => listener(event.key);
      window.addEventListener("storage", handle);
      return () => window.removeEventListener("storage", handle);
    },
    submitPost(url) {
      // Signing out is a POST, so another site can't sign people out with a link.
      const form = document.createElement("form");
      form.method = "post";
      form.action = url;
      document.body.append(form);
      form.submit();
    },
  };
}

const SIGNED_OUT: SessionState = {
  isLoaded: true,
  isSignedIn: false,
  isGuest: false,
  userId: null,
  sessionId: null,
  user: null,
  organization: null,
  actor: null,
  error: null,
};

const LOADING: SessionState = { ...SIGNED_OUT, isLoaded: false };

const UNREACHABLE = "Couldn't reach the server. Check your connection and try again.";

/** A token with less than this many seconds left is renewed before use. */
const MARGIN = 10;

const now = () => Math.floor(Date.now() / 1000);

/** The path and query of a URL, for coming back to it. */
function here(href: string): string {
  const url = new URL(href);
  return `${url.pathname}${url.search}${url.hash}`;
}

function isGuest(token: string): boolean {
  try {
    return decodeJwt(token).claims.guest === true;
  } catch {
    return false;
  }
}

function organizationIn(token: string): ActiveOrganization | null {
  try {
    return (decodeJwt(token).claims.org as ActiveOrganization | undefined) ?? null;
  } catch {
    return null;
  }
}

function actorIn(token: string): string | null {
  try {
    return (decodeJwt(token).claims.act as { sub?: string } | undefined)?.sub ?? null;
  } catch {
    return null;
  }
}

/** Steps a bot would try: they send an email or make an account. */
const GUARDED: ReadonlySet<FlowStep> = new Set([
  "password",
  "code",
  "sign-up",
  "forgot",
  "waitlist",
  "guest",
]);

/** The hosted account page of the Auth app that issued a token. */
function accountUrl(token: string, path = "/account"): string {
  const url = new URL(path, String(decodeJwt(token).claims.iss));
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Multivrs: the token doesn't name an Auth app.");
  return url.toString();
}

/** The app's own form answered an error, with words for the person reading it. */
async function refusal(response: Response): Promise<AuthError> {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  return new AuthError(
    body?.error?.code ?? "request_failed",
    body?.error?.message ?? "Something went wrong. Try again in a moment.",
    response.status,
  );
}

/** Shared by both: the current state, and what only needs an access token. */
abstract class Store {
  language: string | undefined;
  private guarded: Promise<boolean> | null = null;
  private readonly made = new Map<string, { value: string; expiresAt: number }>();
  private current: SessionState;
  private readonly listeners = new Set<() => void>();

  constructor(initial: SessionState) {
    this.current = initial;
  }

  state = (): SessionState => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  protected abstract readonly platform: Platform;
  protected abstract accessToken(): Promise<string | null>;
  protected abstract flowOptions(): Promise<FlowOptions>;
  protected abstract challenge(): Promise<Challenge>;

  async getToken(options: TokenOptions = {}): Promise<string | null> {
    const access = await this.accessToken();
    if (!access || !options.template) return access;
    const { claims } = decodeJwt(access);
    const name = `${claims.sid} ${options.template}`;
    const kept = this.made.get(name);
    if (kept && kept.expiresAt - now() > MARGIN) return kept.value;
    const auth = new Auth({
      issuer: String(claims.iss),
      clientId: String(claims.aud),
      fetch: this.platform.fetch as typeof fetch,
    });
    const { token, expiresIn } = await auth.templateToken(access, options.template);
    this.made.set(name, { value: token, expiresAt: now() + expiresIn });
    return token;
  }

  async phrases(): Promise<Record<string, string>> {
    return (await this.flowOptions()).phrases ?? {};
  }

  async account<T>(path: string, body?: Record<string, unknown>): Promise<T> {
    const token = await this.accessToken();
    if (!token) throw new AuthError("signed_out", "You're signed out. Sign in again.", 401);
    const response = await this.platform.fetch(accountUrl(token, `/v1/me${path}`), {
      method: body ? "POST" : "GET",
      cache: "no-store",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(this.language ? { "accept-language": this.language } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw await refusal(response);
    return (await response.json()) as T;
  }

  /** What was asked, with a solved puzzle where the app wants one. */
  protected async proven(step: FlowStep, body: Record<string, unknown>) {
    if (!GUARDED.has(step)) return body;
    this.guarded ??= this.flowOptions().then((options) => options.botProtection);
    const guarded = await this.guarded.catch((error) => {
      this.guarded = null;
      throw error;
    });
    if (!guarded) return body;
    return { ...body, proof: await solveChallenge(await this.challenge()) };
  }

  protected knows(options: FlowOptions) {
    this.guarded = Promise.resolve(options.botProtection);
  }

  protected set(next: Partial<SessionState>) {
    // The same object while nothing changed, so effects can depend on it.
    if (JSON.stringify(next.organization) === JSON.stringify(this.current.organization))
      next.organization = this.current.organization;
    this.current = { ...this.current, ...next, isLoaded: true };
    for (const listener of this.listeners) listener();
  }

  protected signedOut(error: string | null = null) {
    this.current = { ...SIGNED_OUT, error };
    for (const listener of this.listeners) listener();
  }
}

// ------------------------------------------------------------ with a server

/** What a server render tells the browser about the session. Never a token. */
export interface InitialSession {
  userId: string;
  sessionId: string;
  isGuest?: boolean;
  organization?: ActiveOrganization | null;
  actor?: string | null;
  user?: Profile | null;
}

export interface ServerSessionOptions {
  /** Where the app's sign-in routes live. Default `/api/auth`. */
  basePath?: string;
  /**
   * Who the server said was signed in when it rendered the page: ids only.
   * The profile and a token follow from the session route.
   */
  initial?: InitialSession | null;
}

interface SessionBody {
  signedIn: boolean;
  userId?: string;
  sessionId?: string;
  token?: string;
  expiresAt?: number;
  user?: Profile | null;
}

export class ServerSession extends Store implements SessionSource {
  private readonly basePath: string;
  private token: { value: string; expiresAt: number } | null = null;
  private asking: Promise<string | null> | null = null;

  constructor(
    options: ServerSessionOptions = {},
    protected readonly platform: Platform = browserPlatform(),
  ) {
    const initial = options.initial;
    super(
      initial === undefined
        ? LOADING
        : initial
          ? {
              ...SIGNED_OUT,
              userId: initial.userId,
              sessionId: initial.sessionId,
              user: initial.user ?? null,
              isSignedIn: true,
              isGuest: initial.isGuest ?? false,
              organization: initial.organization ?? null,
              actor: initial.actor ?? null,
            }
          : SIGNED_OUT,
    );
    this.basePath = (options.basePath ?? "/api/auth").replace(/\/+$/, "");
  }

  async load(): Promise<void> {
    await this.ask(true);
  }

  protected async accessToken(): Promise<string | null> {
    if (this.token && this.token.expiresAt - now() > MARGIN) return this.token.value;
    if (this.state().isLoaded && !this.state().isSignedIn) return null;
    return this.ask(false);
  }

  async update(): Promise<void> {
    const before = this.state().organization?.id;
    await this.ask(true, true);
    // The server renders pages for one organization, so load this one again.
    if (this.state().organization?.id !== before)
      this.platform.location.assign(here(this.platform.location.href).split("#")[0] ?? "/");
  }

  private ask(withProfile: boolean, renew = false): Promise<string | null> {
    // Several components asking at once share one request.
    if (this.asking && !withProfile) return this.asking;
    const asking = (async () => {
      const response = await this.platform.fetch(
        `${this.basePath}/session${renew ? "?renew=1" : withProfile ? "" : "?profile=0"}`,
        { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } },
      );
      // No sign-in here, as in an app that only uses the database: a 404, or
      // the app's own page, which a single-page site sends for any address.
      const none =
        response.status === 404 ||
        (response.ok && /html/.test(response.headers.get("content-type") ?? ""));
      if (!response.ok && !none)
        throw new Error(`Multivrs: ${this.basePath}/session answered ${response.status}.`);
      const body: SessionBody = none
        ? { signedIn: false }
        : ((await response.json()) as SessionBody);
      if (!body.signedIn || !body.token) {
        this.token = null;
        this.signedOut();
        return null;
      }
      this.token = { value: body.token, expiresAt: body.expiresAt ?? now() + 60 };
      const changed = body.userId !== this.state().userId;
      this.set({
        isSignedIn: true,
        isGuest: isGuest(body.token),
        userId: body.userId ?? null,
        sessionId: body.sessionId ?? null,
        organization: organizationIn(body.token),
        actor: actorIn(body.token),
        ...(withProfile ? { user: body.user ?? null } : changed ? { user: null } : {}),
      });
      return body.token;
    })();
    this.asking = asking;
    return asking.finally(() => {
      if (this.asking === asking) this.asking = null;
    });
  }

  async signIn(options: SignInOptions & { signUp?: boolean } = {}): Promise<void> {
    const to = new URL(
      `${this.basePath}/${options.signUp ? "sign-up" : "sign-in"}`,
      this.platform.location.href,
    );
    to.searchParams.set("return_to", options.returnTo ?? here(this.platform.location.href));
    if (options.addAccount) to.searchParams.set("add", "1");
    if (options.fresh) to.searchParams.set("fresh", "1");
    if (this.language) to.searchParams.set("language", this.language);
    this.platform.location.assign(`${to.pathname}${to.search}`);
  }

  form: FormActions = {
    options: (invite) => this.flowOptions(invite),
    step: async (step, sent, returnTo) => {
      const body = await this.proven(step, sent);
      const to = returnTo && returnTo !== "/" ? `&return_to=${encodeURIComponent(returnTo)}` : "";
      const result = await this.flow<FlowResult>(`?step=${step}${to}${this.inLanguage("&")}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      });
      if (result.status === "signed_in") await this.load();
      return result;
    },
    provider: async (provider, returnTo) => {
      const from = new URL(this.platform.location.href).pathname;
      this.open("sign-in", { provider, return_to: returnTo, from });
    },
  };

  private inLanguage(join: "?" | "&"): string {
    return this.language ? `${join}language=${encodeURIComponent(this.language)}` : "";
  }

  protected async flowOptions(invite?: string): Promise<FormOptions> {
    const query = invite
      ? `?invite=${encodeURIComponent(invite)}${this.inLanguage("&")}`
      : this.inLanguage("?");
    const options = await this.flow<FormOptions>(query);
    this.knows(options);
    return options;
  }

  protected challenge() {
    return this.flow<Challenge>("?challenge=1");
  }

  async phrases() {
    // Only the words: the form shows the notice.
    const found = await this.flow<FlowOptions>(`?words=1${this.inLanguage("&")}`);
    return found.phrases ?? {};
  }

  private async others<T>(query = "", method = "GET"): Promise<T> {
    const response = await this.platform.fetch(`${this.basePath}/accounts${query}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) throw await refusal(response);
    return (await response.json()) as T;
  }

  async accounts(): Promise<OtherAccount[]> {
    return (await this.others<{ accounts: OtherAccount[] }>()).accounts;
  }

  async switchTo(id: string): Promise<void> {
    await this.others(`?switch=${encodeURIComponent(id)}`, "POST");
    // The server renders pages for whoever is signed in, so load this one again.
    this.platform.location.assign(here(this.platform.location.href).split("#")[0] ?? "/");
  }

  private async flow<T>(query: string, init: RequestInit = {}): Promise<T> {
    const response = await this.platform.fetch(`${this.basePath}/flow${query}`, {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
    });
    if (!response.ok) throw await refusal(response);
    return (await response.json()) as T;
  }

  private open(route: string, params: Record<string, string>) {
    this.platform.location.assign(
      `${this.basePath}/${route}?${new URLSearchParams(params).toString()}`,
    );
  }

  async signOut(): Promise<void> {
    this.platform.submitPost(`${this.basePath}/sign-out`);
  }

  async openAccount(): Promise<void> {
    const token = await this.getToken();
    if (token) this.platform.location.assign(accountUrl(token));
  }
}

// ------------------------------------------------------------ browser only

export interface BrowserSessionOptions {
  /** Your Auth app's address, e.g. `https://acme.auth.multivrs.app`. */
  issuer: string;
  /** The app's client id (`app_…`). Never the secret key. */
  clientId: string;
  /**
   * Where Auth sends people back. Default: your site's root. Add it under
   * Redirect URLs in the dashboard (Development accepts localhost as is).
   */
  redirectUri?: string;
  /** Your page with `<SignIn />` on it, such as `/sign-in`, which is the default. `hosted` is the page Multivrs makes for you. */
  signInUrl?: string;
  /** Your page with `<SignUp />` on it. Default: `signInUrl`, opened as sign-up. */
  signUpUrl?: string;
}

interface Pending {
  state: string;
  verifier: string;
  returnTo: string;
  redirectUri: string;
  /** The form whose provider button they pressed. */
  from?: string;
}

export class BrowserSession extends Store implements SessionSource {
  private readonly auth: Auth;
  private readonly refreshKey: string;
  private readonly pendingKey: string;
  private readonly noticeKey: string;
  private readonly nextKey: string;
  private readonly browserKey: string;
  private readonly othersKey: string;
  private readonly addingKey: string;
  private access: { value: string; expiresAt: number } | null = null;
  private renewing: Promise<string | null> | null = null;
  private stopWatching: (() => void) | null = null;

  constructor(
    private readonly options: BrowserSessionOptions,
    protected readonly platform: Platform = browserPlatform(),
  ) {
    super(LOADING);
    this.auth = new Auth({
      issuer: options.issuer,
      clientId: options.clientId,
      fetch: platform.fetch,
    });
    this.refreshKey = `multivrs:${options.clientId}:refresh`;
    this.pendingKey = `multivrs:${options.clientId}:pending`;
    this.noticeKey = `multivrs:${options.clientId}:notice`;
    this.nextKey = `multivrs:${options.clientId}:next`;
    this.browserKey = `multivrs:${options.clientId}:browser`;
    this.othersKey = `multivrs:${options.clientId}:others`;
    this.addingKey = `multivrs:${options.clientId}:adding`;
  }

  private redirectUri(): string {
    return this.options.redirectUri ?? `${new URL(this.platform.location.href).origin}/`;
  }

  async load(): Promise<void> {
    this.watchOtherTabs();
    const url = new URL(this.platform.location.href);
    const pending = this.readPending();
    if (pending && url.searchParams.get("state") === pending.state) {
      await this.finishSignIn(url, pending);
      return;
    }
    if (!this.platform.local.getItem(this.refreshKey)) {
      this.signedOut();
      return;
    }
    const token = await this.getToken().catch(() => null);
    if (token) await this.loadProfile(token);
  }

  private readPending(): Pending | null {
    try {
      return JSON.parse(this.platform.pending.getItem(this.pendingKey) ?? "null");
    } catch {
      return null;
    }
  }

  private async finishSignIn(url: URL, pending: Pending) {
    this.platform.pending.removeItem(this.pendingKey);
    // The code is single-use; take it out of the address bar and history.
    this.platform.replaceUrl(pending.returnTo);
    const iss = url.searchParams.get("iss");
    const code = url.searchParams.get("code");
    if (iss && iss !== this.auth.issuer) return this.signedOut("wrong_issuer");
    const step = url.searchParams.get("step");
    if (pending.from && (step || url.searchParams.get("outcome") === "waiting")) {
      try {
        const next: FlowResult & { tokens?: Tokens } = step
          ? await this.auth.flow(
              "arrive",
              { step, code_verifier: pending.verifier },
              { session: this.held().refresh, language: this.language },
            )
          : { status: "waiting" };
        if (next.tokens) return await this.accept(next.tokens);
        this.platform.pending.setItem(this.nextKey, JSON.stringify(next));
      } catch (error) {
        const why = error instanceof AuthError && error.status ? error.message : UNREACHABLE;
        this.platform.pending.setItem(this.noticeKey, why);
      }
      this.platform.location.assign(pending.from);
      return;
    }
    if (!code && pending.from) {
      // Back to their form, to say why.
      const why = url.searchParams.get("error_description") ?? "Sign-in was cancelled. Try again.";
      this.platform.pending.setItem(this.noticeKey, why);
      this.platform.location.assign(pending.from);
      return;
    }
    if (!code) return this.signedOut(url.searchParams.get("error") ?? "access_denied");
    try {
      const tokens = await this.auth.exchangeCode(code, pending.verifier, pending.redirectUri);
      await this.accept(tokens);
    } catch (error) {
      this.signedOut(error instanceof AuthError ? error.code : "server_error");
    }
  }

  /** What this browser holds now. */
  private held() {
    return {
      access: this.access?.value,
      refresh: this.platform.local.getItem(this.refreshKey) ?? undefined,
      kept: readKept(this.platform.local.getItem(this.othersKey)),
    };
  }

  private async accept(tokens: Tokens) {
    const adding = !!this.platform.pending.getItem(this.addingKey);
    const before = this.held();
    if (adding || before.kept.length) {
      const kept = await keptAfterSignIn(this.auth, tokens, { ...before, adding });
      this.platform.local.setItem(this.othersKey, JSON.stringify(kept));
      this.platform.pending.removeItem(this.addingKey);
    }
    if (tokens.refreshToken) this.platform.local.setItem(this.refreshKey, tokens.refreshToken);
    this.keep(tokens.accessToken);
    await this.loadProfile(tokens.accessToken);
  }

  private keep(accessToken: string) {
    const { claims } = decodeJwt(accessToken);
    this.access = { value: accessToken, expiresAt: Number(claims.exp ?? now() + 60) };
    const userId = String(claims.sub);
    this.set({
      isSignedIn: true,
      isGuest: claims.guest === true,
      userId,
      sessionId: typeof claims.sid === "string" ? claims.sid : null,
      organization: organizationIn(accessToken),
      actor: actorIn(accessToken),
      error: null,
      ...(userId !== this.state().userId ? { user: null } : {}),
    });
  }

  private async loadProfile(token: string) {
    try {
      this.set({ user: await this.auth.profile(token) });
    } catch {
      // The profile is a nicety; being signed in doesn't depend on it.
    }
  }

  protected async accessToken(): Promise<string | null> {
    if (this.access && this.access.expiresAt - now() > MARGIN) return this.access.value;
    // One renewal at a time in this tab, and across tabs: each refresh token
    // works once, so two tabs racing would end the session.
    this.renewing ??= this.platform
      .exclusive(`multivrs:${this.options.clientId}`, () => this.renew())
      .finally(() => {
        this.renewing = null;
      });
    return this.renewing;
  }

  async update(): Promise<void> {
    this.access = null;
    const token = await this.accessToken();
    if (token) await this.loadProfile(token);
  }

  private async renew(): Promise<string | null> {
    const refreshToken = this.platform.local.getItem(this.refreshKey);
    if (!refreshToken) {
      this.access = null;
      if (this.state().isSignedIn || !this.state().isLoaded) this.signedOut();
      return null;
    }
    try {
      const tokens = await this.auth.refresh(refreshToken);
      if (tokens.refreshToken) this.platform.local.setItem(this.refreshKey, tokens.refreshToken);
      this.keep(tokens.accessToken);
      return tokens.accessToken;
    } catch (error) {
      // Signed out elsewhere, expired, or the token was used twice.
      if (error instanceof AuthError && error.status && error.status < 500) {
        this.platform.local.removeItem(this.refreshKey);
        this.access = null;
        this.signedOut();
        return null;
      }
      throw error;
    }
  }

  form: FormActions = {
    options: async (invite) => {
      const options = await this.flowOptions(invite);
      const notice = this.platform.pending.getItem(this.noticeKey);
      const next = JSON.parse(this.platform.pending.getItem(this.nextKey) ?? "null");
      this.platform.pending.removeItem(this.noticeKey);
      this.platform.pending.removeItem(this.nextKey);
      return { ...options, notice, next };
    },
    step: async (step, body, returnTo) => {
      const { tokens, ...result } = await this.auth.flow(step, await this.proven(step, body), {
        session: this.state().isGuest ? this.held().refresh : undefined,
        language: this.language,
        browser: this.mark(),
        returnTo,
      });
      if (tokens) await this.accept(tokens);
      return result;
    },
    provider: (provider, returnTo) =>
      this.leave({ provider, returnTo, from: here(this.platform.location.href) }),
  };

  /** This browser's mark, so a link in an email knows who asked for it. */
  private mark(): string {
    const kept = this.platform.local.getItem(this.browserKey);
    if (kept) return kept;
    const made = crypto.randomUUID();
    this.platform.local.setItem(this.browserKey, made);
    return made;
  }

  async signIn(options: SignInOptions & { signUp?: boolean } = {}): Promise<void> {
    const returnTo = options.returnTo ?? here(this.platform.location.href);
    const signInUrl = this.options.signInUrl || SIGN_IN_PAGE;
    const own = !options.signUp
      ? signInUrl
      : this.options.signUpUrl || (signInUrl === HOSTED ? HOSTED : asSignUp(signInUrl));
    if (options.addAccount) this.platform.pending.setItem(this.addingKey, "1");
    else this.platform.pending.removeItem(this.addingKey);
    const again = options.addAccount || options.fresh;
    if (own === HOSTED) return this.leave({ returnTo, signUp: options.signUp, again });
    const url = new URL(own, this.platform.location.href);
    if (again) url.searchParams.set(options.addAccount ? "add_account" : "fresh", "1");
    url.searchParams.set("return_to", returnTo);
    this.platform.location.assign(here(url.toString()));
  }

  protected async flowOptions(invite?: string): Promise<FlowOptions> {
    const options = await this.auth.flowOptions(this.language, invite);
    this.knows(options);
    return options;
  }

  protected challenge() {
    return this.auth.challenge();
  }

  async accounts(): Promise<OtherAccount[]> {
    return listed(this.held().kept);
  }

  async switchTo(id: string): Promise<void> {
    const { tokens, kept } = await switchAccount(this.auth, id, this.held());
    this.platform.local.setItem(this.othersKey, JSON.stringify(kept));
    if (!tokens) return;
    if (tokens.refreshToken) this.platform.local.setItem(this.refreshKey, tokens.refreshToken);
    this.keep(tokens.accessToken);
    await this.loadProfile(tokens.accessToken);
  }

  /** Off to Auth, to come back signed in. */
  private async leave(options: {
    returnTo: string;
    signUp?: boolean;
    provider?: Provider;
    from?: string;
    again?: boolean;
  }): Promise<void> {
    const redirectUri = this.redirectUri();
    const { signUp, provider, returnTo, from } = options;
    const { refresh } = this.held();
    const started = await this.auth.signIn({
      redirectUri,
      signUp,
      provider,
      // Their form takes it from there.
      inApp: !!provider && !!from,
      forceLogin: options.again,
      language: this.language,
      // A guest who can't be carried over can still sign in, as someone new.
      guestToken:
        this.state().isGuest && refresh
          ? await this.auth.holdGuest(refresh).catch(() => undefined)
          : undefined,
    });
    const pending: Pending = {
      state: started.state,
      verifier: started.codeVerifier,
      returnTo,
      redirectUri,
      from,
    };
    this.platform.pending.setItem(this.pendingKey, JSON.stringify(pending));
    this.platform.location.assign(started.url);
  }

  async signOut(options: SignOutOptions = {}): Promise<void> {
    // Every account signed in here: someone may be leaving a shared computer.
    const { refresh, kept } = this.held();
    const tokens = [refresh, ...kept.map((one) => one.token)].filter((token) => !!token);
    this.platform.local.removeItem(this.refreshKey);
    this.platform.local.removeItem(this.othersKey);
    this.access = null;
    this.signedOut();
    // Ends the session everywhere, Auth's own pages included.
    await Promise.all(
      tokens.map((token) => this.auth.revoke(token as string).catch(() => undefined)),
    );
    if (options.redirectTo) this.platform.location.assign(options.redirectTo);
  }

  async openAccount(): Promise<void> {
    const token = await this.getToken();
    if (token) this.platform.location.assign(accountUrl(token));
  }

  /** Signing in or out in one tab does the same in the others. */
  private watchOtherTabs() {
    this.stopWatching?.();
    this.stopWatching = this.platform.onStorage((key) => {
      if (key !== this.refreshKey && key !== null) return;
      const has = !!this.platform.local.getItem(this.refreshKey);
      if (!has && this.state().isSignedIn) {
        this.access = null;
        this.signedOut();
      } else if (has && !this.state().isSignedIn) {
        void this.getToken()
          .then((token) => (token ? this.loadProfile(token) : undefined))
          .catch(() => undefined);
      }
    });
  }
}

/** Which of the two an app uses, from what it was given. */
export function sessionFrom(options: {
  issuer?: string;
  clientId?: string;
  redirectUri?: string;
  signInUrl?: string;
  signUpUrl?: string;
  basePath?: string;
  initialSession?: InitialSession | null;
}): SessionSource {
  const { basePath, clientId, initialSession, issuer, redirectUri, signInUrl, signUpUrl } = options;
  if (!issuer && !clientId) return new ServerSession({ basePath, initial: initialSession });
  if (!issuer || !clientId) throw new Error("Multivrs: give both issuer and clientId, or neither.");
  return new BrowserSession({ clientId, issuer, redirectUri, signInUrl, signUpUrl });
}
