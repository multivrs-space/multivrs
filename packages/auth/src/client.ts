import { AuthError } from "./errors";
import { base64UrlEncode, type Claims, KeyStore, verifyJwt } from "./jwt";
import type { Challenge } from "./proof";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AuthConfig {
  /** Your app's Auth address, e.g. `https://acme.auth.multivrs.app`. */
  issuer: string;
  /** The app's client id (`app_…`). */
  clientId: string;
  /** The secret key (`sk_live_…`). Server only; needed for the users API. */
  secretKey?: string;
  /** Where Auth sends people back after they sign in, e.g. `https://acme.com/api/auth/callback`. */
  redirectUri?: string;
  /** Swap in your own fetch (tests, proxies, local development). */
  fetch?: FetchLike;
}

export interface Tokens {
  accessToken: string;
  /** Seconds until the access token expires (60). */
  expiresIn: number;
  refreshToken?: string;
  idToken?: string;
  scope?: string;
}

export interface SignInRequest {
  /** Send to Auth's hosted page. */
  url: string;
  /** Keep these two until the callback (an HttpOnly cookie is ideal). */
  state: string;
  codeVerifier: string;
}

/** How a sign-in form can let people in, and how it should look. */
export interface FlowOptions {
  /** The app's name. */
  name: string;
  logoUrl: string | null;
  /** The brand colour, and a text colour that reads on it. */
  color: string;
  ink: string;
  password: boolean;
  emailCode: boolean;
  username: boolean;
  /** People can sign in with a passkey they made on this site. */
  passkey?: boolean;
  providers: Provider[];
  /** The same providers, with what their buttons need. */
  providerButtons: ProviderButton[];
  minPasswordLength: number;
  /** New people ask to be let in instead of signing up. */
  waitlist: boolean;
  badge: boolean;
  development: boolean;
  /** People may go on without an account. */
  guest: boolean;
  termsUrl: string | null;
  privacyUrl: string | null;
  /** They have to agree to those to sign up. */
  termsRequired: boolean;
  /** Steps that send an email or make an account need a solved challenge. */
  botProtection: boolean;
  /** The Google client id for Google's own prompt, when that's on. */
  oneTapClientId: string | null;
  /** Who the invitation they opened was for. */
  invitedEmail: string | null;
  /** The organization it was to, when it was to one. */
  invitedTo?: string | null;
  /** The form's words in the visitor's language, by the English. */
  phrases: Record<string, string>;
}

/** `google`, `github`, `apple`… or `custom_…` for one you described yourself. */
export type Provider = "google" | "github" | (string & {});

export interface ProviderButton {
  id: Provider;
  label: string;
  /** Its mark as one path. None for Google, whose mark has four colours. */
  icon: { box: string; path: string; color: string | null } | null;
  /** For one of your own. */
  iconUrl: string | null;
}

export type FlowStep =
  | "password"
  | "code"
  | "code/verify"
  | "second-factor"
  | "second-factor/start"
  | "second-factor/confirm"
  | "arrive"
  | "provider/email"
  | "provider/verify"
  | "link"
  | "link/open"
  | "passkey/start"
  | "passkey/finish"
  | "sign-up"
  | "email/verify"
  | "email/resend"
  | "forgot"
  | "reset"
  | "waitlist"
  | "terms"
  | "guest"
  | "token"
  | "google";

/** Where a step of a sign-in form leaves someone. */
export interface FlowResult {
  status:
    | "signed_in"
    /** A code is on its way to `email`. */
    | "check_email"
    /** Ask for their authenticator code, and send it with `step`. */
    | "second_factor"
    /**
     * The app requires two-factor and they haven't set it up yet. Send `step`
     * to `second-factor/start` for the key, then a first code to
     * `second-factor/confirm`.
     */
    | "set_up_second_factor"
    /** Ask them to agree to the terms, then send `step`. */
    | "accept_terms"
    /** `provider` gave no address. Ask for one, and send it with `step`. */
    | "needs_email"
    /** Their link signs in `email`. Unless `atOnce`, ask before opening it. */
    | "open_link"
    /** Ask the browser for a passkey with `passkey`, and send it with `step`. */
    | "use_passkey"
    | "waiting";
  email?: string;
  step?: string;
  provider?: string;
  /** This browser asked for the link, so there's nothing to ask them. */
  atOnce?: boolean;
  /** For their authenticator app: the key, and a QR code of it as SVG. */
  secret?: string;
  qrSvg?: string;
  /** What `navigator.credentials.get` takes, with base64url for bytes. */
  passkey?: unknown;
  /** Show these once, whatever `status` says: they've just set up two-factor. */
  backupCodes?: string[];
}

export interface User {
  id: string;
  /** Your own id for them, from before they came here. */
  external_id: string | null;
  email: string | null;
  email_verified: boolean;
  /** Set when the app has usernames on and they've picked one. */
  username: string | null;
  name: string | null;
  image_url: string | null;
  public_metadata: Record<string, unknown>;
  private_metadata: Record<string, unknown>;
  unsafe_metadata: Record<string, unknown>;
  banned: boolean;
  /** Using the app without an account, for now. */
  guest: boolean;
  /** When they agreed to your terms, if they were asked. */
  legal_accepted_at: string | null;
  created_at: string;
  updated_at: string;
  last_active_at: string | null;
  last_sign_in_at: string | null;
}

/**
 * What anyone may know about the signed-in person, from their access token.
 * Safe to send to the browser: no metadata, no account details.
 */
export interface Profile {
  id: string;
  email: string | null;
  emailVerified: boolean;
  username: string | null;
  name: string | null;
  imageUrl: string | null;
  /** Using the app without an account, for now. */
  isGuest: boolean;
}

/** A link that signs one person in, once. */
export interface SignInToken {
  url: string;
  /** For your own page: `signInWithToken(token)` in React, or the `token` flow step. */
  token: string;
  /** Seconds until it stops working. */
  expires_in: number;
}

/** A link that signs one of your own people in as a user, once. */
export interface ActAsLink extends SignInToken {
  /** How long they stay signed in as the user. */
  session_minutes: number;
}

/** Someone from another service. Give an email address, or how they signed in there. */
export interface ImportedUser {
  /** Their id where they came from. It comes back as `external_id`. */
  external_id?: string;
  email?: string;
  /** Only when the last service had proof of it. */
  email_verified?: boolean;
  username?: string;
  name?: string;
  image_url?: string;
  public_metadata?: Record<string, unknown>;
  private_metadata?: Record<string, unknown>;
  unsafe_metadata?: Record<string, unknown>;
  /** When they first signed up. */
  created_at?: string;
  /** Made with bcrypt, Argon2 or Better Auth. They keep their password. */
  password_hash?: string;
  /** An authenticator app's key, in base32, so theirs goes on working. */
  totp_secret?: string;
  identities?: { provider: Provider; subject: string; email?: string }[];
  banned?: boolean;
}

export interface ImportResult {
  /** `index` is each one's place in the list you sent, from 0. */
  created: { index: number; id: string; external_id: string | null }[];
  skipped: { index: number; reason: string; email?: unknown; external_id?: unknown }[];
}

/** Who is asking, when your server asks for them. */
export interface Visitor {
  ip?: string;
  userAgent?: string;
  /** Their refresh token, so a guest who signs up keeps what they have. */
  session?: string;
  /** The language to answer in, such as `fr`. */
  language?: string;
  /** A random mark kept by this browser. With one, emails can have a link too. */
  browser?: string;
  /** The path on your site that link should go on to. */
  returnTo?: string;
  /** The address of the site they're on, such as `https://acme.com`. Passkeys belong to it. */
  origin?: string;
}

export interface Session {
  id: string;
  user_id: string;
  user_agent: string | null;
  ip: string | null;
  created_at: string;
  last_active_at: string;
  expires_at: string;
  /** They passed a second factor, or used a passkey, to sign in. */
  two_factor: boolean;
  organization_id?: string | null;
  /** Which of your people it really is, when they're signed in as the user. */
  actor?: string | null;
}

/** A team, company or workspace made of your users. */
export interface Organization {
  id: string;
  /** For addresses, such as `/acme`. */
  slug: string;
  name: string;
  image_url: string | null;
  /** Its members can read this. */
  public_metadata: Record<string, unknown>;
  /** Only your server can. */
  private_metadata: Record<string, unknown>;
  /** How many people are in it. */
  members: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type OrganizationDetails = Partial<
  Pick<Organization, "name" | "slug" | "image_url" | "public_metadata" | "private_metadata">
>;

export interface OrganizationMember {
  user_id: string;
  email: string | null;
  name: string | null;
  image_url: string | null;
  role: string;
  /** The short names of the teams they're in. */
  teams: string[];
  joined_at: string;
}

/** `join`: people with an address there join when they sign in. `suggest`: they're offered to. */
export type DomainMode = "join" | "suggest";

/** An email domain an organization says is its own. */
export interface OrganizationDomain {
  id: string;
  domain: string;
  mode: DomainMode;
  /** What people who join this way get. */
  role: string;
  /** Nobody joins until it's verified. */
  verified_at: string | null;
  created_at: string;
  /** The DNS record to add, until then. */
  record: { type: string; name: string; value: string } | null;
}

/** Some of an organization's people. */
export interface OrganizationTeam {
  id: string;
  /** What tokens call it, in `org.teams`. Never changes. */
  slug: string;
  name: string;
  members: number;
  created_at: string;
}

export interface OrganizationInvitation {
  id: string;
  organization_id: string;
  organization_name: string;
  organization_image_url: string | null;
  email: string;
  role: string;
  sent_at: string;
  expires_at: string;
}

interface Page {
  query?: string;
  limit?: number;
  offset?: number;
}

/** `?limit=10`, or nothing. */
function queryOf(values: object): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined) query.set(key, String(value));
  return query.size ? `?${query}` : "";
}

function randomToken(bytes = 32): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

function tokensFrom(body: Record<string, unknown>): Tokens {
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  return {
    accessToken: String(body.access_token),
    expiresIn: Number(body.expires_in ?? 60),
    refreshToken: text(body.refresh_token),
    idToken: text(body.id_token),
    scope: text(body.scope),
  };
}

/** One shared key cache per process, so every request reuses fetched keys. */
const sharedKeys = new WeakMap<FetchLike, KeyStore>();

export class Auth {
  readonly issuer: string;
  readonly clientId: string;
  private readonly secretKey?: string;
  private readonly redirectUri?: string;
  private readonly fetcher: FetchLike;
  private readonly keys: KeyStore;

  constructor(config: AuthConfig) {
    if (!config.issuer) throw new AuthError("config", "Multivrs Auth: issuer is required.");
    if (!config.clientId) throw new AuthError("config", "Multivrs Auth: clientId is required.");
    this.issuer = config.issuer.replace(/\/+$/, "");
    this.clientId = config.clientId;
    this.secretKey = config.secretKey;
    this.redirectUri = config.redirectUri;
    this.fetcher = config.fetch ?? ((input, init) => fetch(input, init));
    const fetchKey = config.fetch ?? fetch;
    let keys = sharedKeys.get(fetchKey);
    if (!keys) {
      keys = new KeyStore(this.fetcher);
      sharedKeys.set(fetchKey, keys);
    }
    this.keys = keys;
  }

  // ---------------------------------------------------------------- sign in

  /**
   * A link to the hosted sign-in (or sign-up) page, with PKCE. With `provider`
   * it goes straight to that provider instead.
   */
  async signIn(
    options: {
      redirectUri?: string;
      signUp?: boolean;
      forceLogin?: boolean;
      provider?: Provider;
      scope?: string;
      /** Your own unguessable value to check in the callback; made for you if left out. */
      state?: string;
      /** From `holdGuest`, so a guest comes back with an account and the same id. */
      guestToken?: string;
      /**
       * With `provider`: whatever is left after it, such as a second factor,
       * comes back as `step` for the flow's `arrive`, to finish on your page.
       */
      inApp?: boolean;
      /** Come straight back, signed in or not, without showing them anything. */
      silent?: boolean;
      /** The language for the page, such as `fr`. */
      language?: string;
    } = {},
  ): Promise<SignInRequest> {
    const redirectUri = options.redirectUri ?? this.redirectUri;
    if (!redirectUri)
      throw new AuthError("config", "Multivrs Auth: redirectUri is required to sign in.");
    const state = options.state ?? randomToken(24);
    const codeVerifier = randomToken(48);
    const url = new URL(`${this.issuer}/oauth/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.clientId,
      redirect_uri: redirectUri,
      scope: options.scope ?? "openid email profile",
      state,
      code_challenge: await pkceChallenge(codeVerifier),
      code_challenge_method: "S256",
      ...(options.signUp ? { screen_hint: "sign_up" } : {}),
      ...(options.forceLogin ? { prompt: "login" } : {}),
      ...(options.silent ? { prompt: "none" } : {}),
      ...(options.provider ? { provider: options.provider } : {}),
      ...(options.inApp ? { in_app: "1" } : {}),
      ...(options.guestToken ? { guest_token: options.guestToken } : {}),
      ...(options.language ? { ui_locales: options.language } : {}),
    }).toString();
    return { url: url.toString(), state, codeVerifier };
  }

  // ---------------------------------------------------------------- your own form

  /** What a sign-in form on your own page should offer. */
  async flowOptions(language?: string, invite?: string, origin?: string): Promise<FlowOptions> {
    const query = invite ? `?invite=${encodeURIComponent(invite)}` : "";
    const response = await this.fetcher(`${this.issuer}/v1/flow/options${query}`, {
      headers: this.flowHeaders({ language, origin }),
    });
    if (!response.ok) throw await this.failure(response);
    const body = (await response.json()) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" && value ? value : null);
    return {
      name: String(body.name),
      logoUrl: typeof body.logo_url === "string" ? body.logo_url : null,
      color: String(body.color),
      ink: String(body.ink),
      password: body.password === true,
      emailCode: body.email_code === true,
      username: body.username === true,
      passkey: body.passkey === true,
      providers: body.providers as Provider[],
      providerButtons: providerButtons(body),
      minPasswordLength: Number(body.min_password_length ?? 8),
      waitlist: body.waitlist === true,
      badge: body.badge === true,
      development: body.development === true,
      guest: body.guest === true,
      termsUrl: text(body.terms_url),
      privacyUrl: text(body.privacy_url),
      termsRequired: body.terms_required === true,
      botProtection: body.bot_protection === true,
      oneTapClientId: text(body.one_tap_client_id),
      invitedEmail: text(body.invited_email),
      invitedTo: text(body.invited_to),
      phrases: (body.phrases as Record<string, string> | undefined) ?? {},
    };
  }

  /**
   * One step of signing in from your own form. On a server, pass on the
   * visitor's address and browser: Auth limits guessing by them.
   */
  async flow(
    step: FlowStep,
    { proof, ...body }: Record<string, unknown>,
    visitor: Visitor = {},
  ): Promise<FlowResult & { tokens?: Tokens }> {
    const response = await this.fetcher(`${this.issuer}/v1/flow/${step}`, {
      method: "POST",
      headers: this.flowHeaders(visitor, proof),
      body: JSON.stringify(body),
    });
    if (!response.ok) throw await this.failure(response);
    const answer = (await response.json()) as FlowResult & Record<string, unknown>;
    return {
      status: answer.status,
      email: answer.email,
      step: answer.step,
      provider: answer.provider,
      atOnce: answer.at_once as boolean | undefined,
      secret: answer.secret,
      passkey: answer.passkey,
      qrSvg: answer.qr_svg as string | undefined,
      backupCodes: answer.backup_codes as string[] | undefined,
      tokens: answer.status === "signed_in" ? tokensFrom(answer) : undefined,
    };
  }

  /** A puzzle for the browser, for apps with bot protection on. See `solveChallenge`. */
  async challenge(): Promise<Challenge> {
    const response = await this.fetcher(`${this.issuer}/v1/flow/challenge`, {
      headers: this.flowHeaders(),
    });
    if (!response.ok) throw await this.failure(response);
    return (await response.json()) as Challenge;
  }

  /**
   * A guest is leaving for the hosted page or a provider's. Give the answer to
   * `signIn` as `guestToken`. Undefined when they aren't a guest.
   */
  async holdGuest(refreshToken: string): Promise<string | undefined> {
    const response = await this.fetcher(`${this.issuer}/v1/flow/guest/hold`, {
      method: "POST",
      headers: this.flowHeaders({ session: refreshToken }),
      body: "{}",
    });
    if (!response.ok) throw await this.failure(response);
    const body = (await response.json()) as { guest_token: string | null };
    return body.guest_token ?? undefined;
  }

  /**
   * A token for another service, made from one of the app's token templates.
   * Works with the signed-in person's access token, on the server or in the browser.
   */
  async templateToken(
    accessToken: string,
    template: string,
  ): Promise<{ token: string; expiresIn: number }> {
    const url = `${this.issuer}/v1/flow/tokens/${encodeURIComponent(template)}`;
    const response = await this.fetcher(url, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
    if (!response.ok) throw await this.failure(response);
    const body = (await response.json()) as { token: string; expires_in: number };
    return { token: body.token, expiresIn: body.expires_in };
  }

  private flowHeaders(visitor: Visitor = {}, proof?: unknown): HeadersInit {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (this.secretKey) {
      headers.authorization = `Bearer ${this.secretKey}`;
      if (visitor.ip) headers["x-multivrs-client-ip"] = visitor.ip;
      if (visitor.userAgent) headers["x-multivrs-client-agent"] = visitor.userAgent;
      if (visitor.origin) headers["x-multivrs-origin"] = visitor.origin;
    }
    if (visitor.language) headers["accept-language"] = visitor.language;
    if (visitor.session) headers["x-multivrs-session"] = visitor.session;
    if (visitor.browser) headers["x-multivrs-browser"] = visitor.browser;
    if (visitor.returnTo) headers["x-multivrs-return-to"] = visitor.returnTo;
    if (typeof proof === "string") headers["x-multivrs-proof"] = proof;
    return headers;
  }

  /** Swap the code from the callback for tokens. */
  async exchangeCode(
    code: string,
    codeVerifier: string,
    redirectUri = this.redirectUri,
  ): Promise<Tokens> {
    if (!redirectUri) throw new AuthError("config", "Multivrs Auth: redirectUri is required.");
    return this.token({
      grant_type: "authorization_code",
      code,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
    });
  }

  /** A fresh access token for a live session. */
  async refresh(refreshToken: string): Promise<Tokens> {
    return this.token({ grant_type: "refresh_token", refresh_token: refreshToken });
  }

  /** End the session behind a refresh token everywhere, including Auth's own pages. */
  async revoke(refreshToken: string): Promise<void> {
    const response = await this.fetcher(`${this.issuer}/oauth/revoke`, {
      method: "POST",
      headers: this.clientHeaders(),
      body: new URLSearchParams({ token: refreshToken, client_id: this.clientId }),
    });
    if (!response.ok) throw await this.failure(response);
  }

  /** The signed-in person's public profile, read with their access token. Needs no secret key. */
  async profile(accessToken: string): Promise<Profile> {
    const response = await this.fetcher(`${this.issuer}/oauth/userinfo`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
    if (!response.ok) throw await this.failure(response);
    const info = (await response.json()) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" && value ? value : null);
    return {
      id: String(info.sub),
      email: text(info.email),
      emailVerified: info.email_verified === true,
      username: text(info.preferred_username),
      name: text(info.name),
      imageUrl: text(info.picture),
      isGuest: info.guest === true,
    };
  }

  /** Check an access token and return its claims. Throws `AuthError` if it isn't valid. */
  async verify(accessToken: string): Promise<Claims> {
    return verifyJwt(accessToken, {
      keys: this.keys,
      issuer: this.issuer,
      audience: this.clientId,
    });
  }

  private clientHeaders(): HeadersInit {
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    };
    if (this.secretKey)
      headers.authorization = `Basic ${btoa(`${this.clientId}:${this.secretKey}`)}`;
    return headers;
  }

  private async token(params: Record<string, string>): Promise<Tokens> {
    const response = await this.fetcher(`${this.issuer}/oauth/token`, {
      method: "POST",
      headers: this.clientHeaders(),
      body: new URLSearchParams({ ...params, client_id: this.clientId }),
    });
    if (!response.ok) throw await this.failure(response);
    return tokensFrom((await response.json()) as Record<string, unknown>);
  }

  private async failure(response: Response): Promise<AuthError> {
    const body = (await response.json().catch(() => ({}))) as {
      error?: string | { code?: string; message?: string };
      error_description?: string;
    };
    if (typeof body.error === "string") {
      return new AuthError(body.error, body.error_description ?? body.error, response.status);
    }
    return new AuthError(
      body.error?.code ?? (response.status === 404 ? "not_found" : "request_failed"),
      body.error?.message ?? `Request failed (${response.status}).`,
      response.status,
    );
  }

  // ---------------------------------------------------------------- server API

  private async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.secretKey)
      throw new AuthError("config", "Multivrs Auth: secretKey is required for the server API.");
    const response = await this.fetcher(`${this.issuer}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    if (!response.ok) throw await this.failure(response);
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  readonly users = {
    list: (
      options: { limit?: number; offset?: number; email?: string; external_id?: string } = {},
    ) => this.api<{ data: User[]; total: number }>(`/v1/users${queryOf(options)}`),
    get: (id: string) =>
      this.api<User & { identities: { id: string; kind: string; email: string | null }[] }>(
        `/v1/users/${encodeURIComponent(id)}`,
      ),
    update: (
      id: string,
      changes: Partial<
        Pick<
          User,
          | "external_id"
          | "username"
          | "name"
          | "image_url"
          | "public_metadata"
          | "private_metadata"
          | "unsafe_metadata"
        >
      >,
    ) =>
      this.api<User>(`/v1/users/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(changes),
      }),
    delete: (id: string) =>
      this.api<void>(`/v1/users/${encodeURIComponent(id)}`, { method: "DELETE" }),
    /** The organizations they're in, and their role in each. */
    organizations: (id: string) =>
      this.api<{
        data: (Pick<Organization, "id" | "slug" | "name" | "image_url"> & { role: string })[];
      }>(`/v1/users/${encodeURIComponent(id)}/organizations`),
    sessions: (id: string) =>
      this.api<{ data: Session[] }>(`/v1/users/${encodeURIComponent(id)}/sessions`),
    /**
     * A link that signs this person in, once: to help them in support, or to
     * bring them over from another app. Anyone who opens it is in, so send it
     * only to them. `returnTo` is one of your redirect URLs, or a path on the
     * hosted pages.
     */
    createSignInToken: (
      id: string,
      options: { expiresInMinutes?: number; returnTo?: string } = {},
    ) =>
      this.api<SignInToken>(`/v1/users/${encodeURIComponent(id)}/sign-in-tokens`, {
        method: "POST",
        body: JSON.stringify({
          expires_in_minutes: options.expiresInMinutes,
          return_to: options.returnTo,
        }),
      }),
    /**
     * A link that signs one of your own people in as this user, to see what
     * they see. They can't change the user's account, tokens say who it really
     * is in `act.sub`, and your app's log keeps it. The link works for ten
     * minutes, once.
     */
    actAs: (
      id: string,
      options: {
        /** Who is doing it: your own id or name for them. */
        actor: string;
        /** Up to 480. An hour unless you say otherwise. */
        sessionMinutes?: number;
        returnTo?: string;
      },
    ) =>
      this.api<ActAsLink>(`/v1/users/${encodeURIComponent(id)}/act-as`, {
        method: "POST",
        body: JSON.stringify({
          actor: options.actor,
          session_minutes: options.sessionMinutes,
          return_to: options.returnTo,
        }),
      }),
    /**
     * Bring people over from another service, with their passwords. Any number:
     * they go 100 at a time. No one gets an email, and no webhooks are sent.
     */
    import: async (people: ImportedUser[]): Promise<ImportResult> => {
      const all: ImportResult = { created: [], skipped: [] };
      for (let from = 0; from < people.length; from += 100) {
        const done = await this.api<ImportResult>("/v1/users/import", {
          method: "POST",
          body: JSON.stringify({ users: people.slice(from, from + 100) }),
        });
        const placed = <T extends { index: number }>(one: T) => ({
          ...one,
          index: one.index + from,
        });
        all.created.push(...done.created.map(placed));
        all.skipped.push(...done.skipped.map(placed));
      }
      return all;
    },
  };

  /** Turn organizations on in your Auth app first. An `id` can also be its slug. */
  readonly organizations = {
    list: (options: Page = {}) =>
      this.api<{ data: Organization[]; total: number }>(`/v1/organizations${queryOf(options)}`),
    get: (id: string) => this.api<Organization>(organizationPath(id)),
    /** `created_by` is the id of the user to make its first admin. */
    create: (details: OrganizationDetails & { name: string; created_by?: string }) =>
      this.api<Organization>("/v1/organizations", {
        method: "POST",
        body: JSON.stringify(details),
      }),
    update: (id: string, changes: OrganizationDetails) =>
      this.api<Organization>(organizationPath(id), {
        method: "PATCH",
        body: JSON.stringify(changes),
      }),
    delete: (id: string) => this.api<void>(organizationPath(id), { method: "DELETE" }),
    members: (id: string, options: Page = {}) =>
      this.api<{ data: OrganizationMember[]; total: number }>(
        `${organizationPath(id)}/members${queryOf(options)}`,
      ),
    /** Straight in, with no email. Default role: `member`. */
    addMember: (id: string, userId: string, role?: string) =>
      this.api<void>(`${organizationPath(id)}/members`, {
        method: "POST",
        body: JSON.stringify({ user_id: userId, role }),
      }),
    setRole: (id: string, userId: string, role: string) =>
      this.api<void>(`${organizationPath(id)}/members/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      }),
    removeMember: (id: string, userId: string) =>
      this.api<void>(`${organizationPath(id)}/members/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      }),
    invitations: (id: string) =>
      this.api<{ data: OrganizationInvitation[] }>(`${organizationPath(id)}/invitations`),
    /** Email people a link to join. `skipped` says who it left out, and why. */
    invite: (id: string, emails: string[], role?: string) =>
      this.api<{ invited: string[]; skipped: { email: string; reason: string }[] }>(
        `${organizationPath(id)}/invitations`,
        { method: "POST", body: JSON.stringify({ emails, role }) },
      ),
    revokeInvitation: (id: string, invitationId: string) =>
      this.api<void>(`${organizationPath(id)}/invitations/${encodeURIComponent(invitationId)}`, {
        method: "DELETE",
      }),
    /** Turn email domains on in your Auth app first. */
    domains: (id: string) =>
      this.api<{ data: OrganizationDomain[] }>(`${organizationPath(id)}/domains`),
    /** The answer's `record` is what they add to their DNS before `verifyDomain`. */
    addDomain: (id: string, domain: { domain: string; mode?: DomainMode; role?: string }) =>
      this.api<OrganizationDomain>(`${organizationPath(id)}/domains`, {
        method: "POST",
        body: JSON.stringify(domain),
      }),
    updateDomain: (id: string, domainId: string, changes: { mode?: DomainMode; role?: string }) =>
      this.api<OrganizationDomain>(domainPath(id, domainId), {
        method: "PATCH",
        body: JSON.stringify(changes),
      }),
    /** Look for its DNS record. Throws `AuthError` until it's there. */
    verifyDomain: (id: string, domainId: string) =>
      this.api<OrganizationDomain>(`${domainPath(id, domainId)}/verify`, { method: "POST" }),
    /** People who joined through it stay. */
    removeDomain: (id: string, domainId: string) =>
      this.api<void>(domainPath(id, domainId), { method: "DELETE" }),
    /** Turn teams on in your Auth app first. */
    teams: (id: string) => this.api<{ data: OrganizationTeam[] }>(`${organizationPath(id)}/teams`),
    /** `slug` is what tokens call it: made from the name if left out, and never changed. */
    createTeam: (id: string, team: { name: string; slug?: string }) =>
      this.api<OrganizationTeam>(`${organizationPath(id)}/teams`, {
        method: "POST",
        body: JSON.stringify(team),
      }),
    renameTeam: (id: string, teamId: string, name: string) =>
      this.api<OrganizationTeam>(teamPath(id, teamId), {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),
    /** Its people stay in the organization. */
    deleteTeam: (id: string, teamId: string) =>
      this.api<void>(teamPath(id, teamId), { method: "DELETE" }),
    addToTeam: (id: string, teamId: string, userId: string) =>
      this.api<void>(`${teamPath(id, teamId)}/members/${encodeURIComponent(userId)}`, {
        method: "PUT",
      }),
    removeFromTeam: (id: string, teamId: string, userId: string) =>
      this.api<void>(`${teamPath(id, teamId)}/members/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      }),
  };

  readonly sessions = {
    /** Is this session still live? Use when a 60-second-old token isn't fresh enough. */
    get: (id: string) => this.api<Session>(`/v1/sessions/${encodeURIComponent(id)}`),
    revoke: (id: string) =>
      this.api<void>(`/v1/sessions/${encodeURIComponent(id)}/revoke`, { method: "POST" }),
  };
}

function organizationPath(id: string): string {
  return `/v1/organizations/${encodeURIComponent(id)}`;
}

function domainPath(id: string, domainId: string): string {
  return `${organizationPath(id)}/domains/${encodeURIComponent(domainId)}`;
}

function teamPath(id: string, teamId: string): string {
  return `${organizationPath(id)}/teams/${encodeURIComponent(teamId)}`;
}

export function createAuth(config: AuthConfig): Auth {
  return new Auth(config);
}

/** An older Auth service names the providers and nothing more. */
function providerButtons(body: Record<string, unknown>): ProviderButton[] {
  type Told = Omit<ProviderButton, "iconUrl"> & { icon_url: string | null };
  const told = body.provider_buttons as Told[] | undefined;
  if (told) return told.map(({ icon_url: iconUrl, ...button }) => ({ ...button, iconUrl }));
  return (body.providers as Provider[]).map((id) => ({
    id,
    label: id === "github" ? "GitHub" : "Google",
    icon: null,
    iconUrl: null,
  }));
}
