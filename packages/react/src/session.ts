// Who is signed in, kept in step with Auth. Two ways to do it, with the same
// shape, so the hooks don't care which one the app uses:
//
// - ServerSession: the app has a server (swift-rust, Next.js, Express, Hono,
//   Bun) with the Multivrs sign-in routes. Tokens stay in its HttpOnly
//   cookies; the browser asks the server's /session route.
// - BrowserSession: a single-page app with no server of its own. The browser
//   signs in with PKCE and keeps the refresh token, which Auth swaps for a new
//   one on every use.

import {
  Auth,
  AuthError,
  decodeJwt,
  type FlowOptions,
  type FlowResult,
  type FlowStep,
  type Profile,
  type Provider,
  type Tokens,
} from "@multivrs/auth";

export type { FlowOptions, FlowResult, FlowStep, Profile, Provider };

export interface SessionState {
  /** False until the first check is done. Render nothing auth-related before. */
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null;
  sessionId: string | null;
  /** The signed-in person's public profile. */
  user: Profile | null;
  /** Why the last sign-in failed, such as "access_denied". */
  error: string | null;
}

export interface SignInOptions {
  /** Where to land afterwards. Default: the page they're on. */
  returnTo?: string;
}

export interface SignOutOptions {
  /** Where to go afterwards. A server app goes where its own setting says. */
  redirectTo?: string;
}

/** What a form should offer, and what went wrong on the way back to it. */
export interface FormOptions extends FlowOptions {
  /** Why Google or GitHub didn't work, once. */
  notice: string | null;
}

/** What `<SignIn />` needs to do its work. */
export interface FormActions {
  options(): Promise<FormOptions>;
  /** One step. When it signs them in, the session is ready by the time it returns. */
  step(step: FlowStep, body: Record<string, unknown>): Promise<FlowResult>;
  /** Leave for Google or GitHub, landing on `returnTo`, or back here if it fails. */
  provider(provider: Provider, returnTo: string): Promise<void>;
  /** Finish on the page Multivrs hosts: setting up two-factor happens there. */
  hosted(returnTo: string): Promise<void>;
}

export interface SessionSource {
  form: FormActions;
  state(): SessionState;
  subscribe(listener: () => void): () => void;
  /** Check who is signed in (and finish a sign-in on the way back). */
  load(): Promise<void>;
  /** A fresh access token for Multivrs APIs, or null when signed out. */
  getToken(): Promise<string | null>;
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
  userId: null,
  sessionId: null,
  user: null,
  error: null,
};

const LOADING: SessionState = { ...SIGNED_OUT, isLoaded: false };

/** A token with less than this many seconds left is renewed before use. */
const MARGIN = 10;

const now = () => Math.floor(Date.now() / 1000);

/** The path and query of a URL, for coming back to it. */
function here(href: string): string {
  const url = new URL(href);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The hosted account page of the Auth app that issued a token. */
function accountUrl(token: string): string {
  const url = new URL("/account", String(decodeJwt(token).claims.iss));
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

/** Shared by both: listeners and the current state. */
abstract class Store {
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

  protected set(next: Partial<SessionState>) {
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
    private readonly platform: Platform = browserPlatform(),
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
            }
          : SIGNED_OUT,
    );
    this.basePath = (options.basePath ?? "/api/auth").replace(/\/+$/, "");
  }

  async load(): Promise<void> {
    await this.ask(true);
  }

  async getToken(): Promise<string | null> {
    if (this.token && this.token.expiresAt - now() > MARGIN) return this.token.value;
    if (this.state().isLoaded && !this.state().isSignedIn) return null;
    return this.ask(false);
  }

  private ask(withProfile: boolean): Promise<string | null> {
    // Several components asking at once share one request.
    if (this.asking && !withProfile) return this.asking;
    const asking = (async () => {
      const response = await this.platform.fetch(
        `${this.basePath}/session${withProfile ? "" : "?profile=0"}`,
        { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } },
      );
      if (!response.ok)
        throw new Error(`Multivrs: ${this.basePath}/session answered ${response.status}.`);
      const body = (await response.json()) as SessionBody;
      if (!body.signedIn || !body.token) {
        this.token = null;
        this.signedOut();
        return null;
      }
      this.token = { value: body.token, expiresAt: body.expiresAt ?? now() + 60 };
      const changed = body.userId !== this.state().userId;
      this.set({
        isSignedIn: true,
        userId: body.userId ?? null,
        sessionId: body.sessionId ?? null,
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
    this.platform.location.assign(`${to.pathname}${to.search}`);
  }

  form: FormActions = {
    options: () => this.flow<FormOptions>(""),
    step: async (step, body) => {
      const result = await this.flow<FlowResult>(`?step=${step}`, {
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
    hosted: async (returnTo) => this.open("sign-in", { hosted: "1", return_to: returnTo }),
  };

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
  /** Your Auth app's address, e.g. `https://acme.auth.multivrs.space`. */
  issuer: string;
  /** The app's client id (`app_…`). Never the secret key. */
  clientId: string;
  /**
   * Where Auth sends people back. Default: your site's root. Add it under
   * Redirect URLs in the dashboard (Development accepts localhost as is).
   */
  redirectUri?: string;
  /** Your page with `<SignIn />` on it, such as `/sign-in`. Default: the one Multivrs hosts. */
  signInUrl?: string;
  /** Your page with `<SignUp />` on it. Default: `signInUrl`. */
  signUpUrl?: string;
}

interface Pending {
  state: string;
  verifier: string;
  returnTo: string;
  redirectUri: string;
  /** The form whose Google or GitHub button they pressed. */
  from?: string;
}

export class BrowserSession extends Store implements SessionSource {
  private readonly auth: Auth;
  private readonly refreshKey: string;
  private readonly pendingKey: string;
  private readonly noticeKey: string;
  private access: { value: string; expiresAt: number } | null = null;
  private renewing: Promise<string | null> | null = null;
  private stopWatching: (() => void) | null = null;

  constructor(
    private readonly options: BrowserSessionOptions,
    private readonly platform: Platform = browserPlatform(),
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
  }

  private redirectUri(): string {
    return this.options.redirectUri ?? `${new URL(this.platform.location.href).origin}/`;
  }

  async load(): Promise<void> {
    this.watchOtherTabs();
    const url = new URL(this.platform.location.href);
    const pending = this.readPending();
    const returned =
      url.searchParams.has("state") &&
      (url.searchParams.has("code") || url.searchParams.has("error"));
    if (returned && pending && url.searchParams.get("state") === pending.state) {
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

  private async accept(tokens: Tokens) {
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
      userId,
      sessionId: typeof claims.sid === "string" ? claims.sid : null,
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

  async getToken(): Promise<string | null> {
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
    options: async () => {
      const options = await this.auth.flowOptions();
      const notice = this.platform.pending.getItem(this.noticeKey);
      this.platform.pending.removeItem(this.noticeKey);
      return { ...options, notice };
    },
    step: async (step, body) => {
      const { tokens, ...result } = await this.auth.flow(step, body);
      if (tokens) await this.accept(tokens);
      return result;
    },
    provider: (provider, returnTo) =>
      this.leave({ provider, returnTo, from: here(this.platform.location.href) }),
    hosted: (returnTo) => this.leave({ returnTo }),
  };

  async signIn(options: SignInOptions & { signUp?: boolean } = {}): Promise<void> {
    const returnTo = options.returnTo ?? here(this.platform.location.href);
    const { signInUrl, signUpUrl = signInUrl } = this.options;
    const own = options.signUp ? signUpUrl : signInUrl;
    if (!own) return this.leave({ returnTo, signUp: options.signUp });
    const url = new URL(own, this.platform.location.href);
    url.searchParams.set("return_to", returnTo);
    this.platform.location.assign(here(url.toString()));
  }

  /** Off to Auth, to come back signed in. */
  private async leave(options: {
    returnTo: string;
    signUp?: boolean;
    provider?: Provider;
    from?: string;
  }): Promise<void> {
    const redirectUri = this.redirectUri();
    const { signUp, provider, returnTo, from } = options;
    const started = await this.auth.signIn({ redirectUri, signUp, provider });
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
    const refreshToken = this.platform.local.getItem(this.refreshKey);
    this.platform.local.removeItem(this.refreshKey);
    this.access = null;
    this.signedOut();
    // Ends the session everywhere, Auth's own pages included.
    if (refreshToken) await this.auth.revoke(refreshToken).catch(() => undefined);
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
