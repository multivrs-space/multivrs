// Multivrs for any page, with no framework.
//
//   import { createMultivrs } from "@multivrs/js";
//
//   const multivrs = createMultivrs({
//     issuer: "https://acme.auth.multivrs.app",
//     clientId: "app_…",
//   });
//
//   multivrs.subscribe((session) => {
//     if (!session.isLoaded) return;
//     header.textContent = session.isSignedIn ? `Hi ${session.user?.name}` : "Hello";
//   });
//   multivrs.show("sign-in", document.querySelector("#sign-in"));
//   multivrs.show("user-button", document.querySelector("#user"));
//
// Leave out `issuer` and `clientId` when your server has the Multivrs sign-in
// routes at /api/auth.

import { allows, type Needs } from "@multivrs/auth";
import {
  type Appearance,
  type FlowResult,
  type InitialSession,
  joinFromLink,
  type OrganizationsStore,
  type OtherAccount,
  organizationsOf,
  type SessionSource,
  type SessionState,
  type SignInOptions,
  type SignOutOptions,
  sessionFrom,
  type TokenOptions,
} from "@multivrs/auth/browser";
import type { Data, DataOptions } from "@multivrs/data";
import { dataFor } from "@multivrs/data/person";
import { type ScreenName, type Screens, type Shown, showScreen } from "./screens";

export { AuthError, type Needs } from "@multivrs/auth";
export type {
  ActiveOrganization,
  Appearance,
  AppearanceColor,
  AppearancePage,
  AppearancePart,
  AppearanceTheme,
  FlowResult,
  InitialSession,
  MyInvitation,
  MyOrganization,
  OrganizationSuggestion,
  Organizations,
  OrganizationsStore,
  OtherAccount,
  Profile,
  ScreenAppearance,
  SessionState,
  SignInOptions,
  SignOutOptions,
  TokenOptions,
} from "@multivrs/auth/browser";
export type { ScreenName, Screens, Shown } from "./screens";

export interface MultivrsOptions {
  /**
   * For an app with no server of its own: your Auth app's address. With
   * `clientId`, the browser signs people in itself. Leave both out when your
   * server has the Multivrs sign-in routes.
   */
  issuer?: string;
  /** Your Auth app's client id (`app_…`), with `issuer`. Never the secret key. */
  clientId?: string;
  /** Browser-only apps: where Auth sends people back. Default: your site's root. */
  redirectUri?: string;
  /** Browser-only apps: your page with the sign-in screen on it. Default: `/sign-in`. `hosted` is the page Multivrs makes for you. */
  signInUrl?: string;
  /** Browser-only apps: your page with the sign-up screen. Default: `signInUrl`. */
  signUpUrl?: string;
  /** Apps with a server: where its sign-in routes live. Default `/api/auth`. */
  basePath?: string;
  /**
   * Apps with a server: who was signed in when the page was made, so it knows
   * from the start. `null` means nobody.
   */
  initialSession?: InitialSession | null;
  /** How every screen looks: a theme, colours, your logo, the page around sign-in. */
  appearance?: Appearance;
  /** The language for sign-in, such as `fr`. Default: your page's `lang`. */
  language?: string;
  /** Your own words, by the English ones: `{ "Sign in": "Log in" }`. */
  localization?: Record<string, string>;
  /** Your database's address and public key, for `multivrs.data`. */
  data?: Omit<DataOptions, "token">;
}

export interface Multivrs {
  /** Who is signed in now. Until `isLoaded`, nobody knows yet. */
  readonly session: SessionState;
  /** Hear who is signed in, now and at every change. Returns how to stop. */
  subscribe(listener: (session: SessionState) => void): () => void;
  /** Settles once it's known who is signed in. */
  ready(): Promise<SessionState>;
  /** Whether they may do something in their organization. For what to show; your server still checks. */
  has(needs: Needs): boolean;
  /** A fresh access token for your own API or Multivrs, or null when signed out. */
  getToken(options?: TokenOptions): Promise<string | null>;
  signIn(options?: SignInOptions): Promise<void>;
  signUp(options?: SignInOptions): Promise<void>;
  /** Go on without an account. Signing up later keeps their user id. */
  continueAsGuest(): Promise<void>;
  /** Sign in with a token your server made with `users.createSignInToken`. */
  signInWithToken(token: string): Promise<FlowResult>;
  signOut(options?: SignOutOptions): Promise<void>;
  /** Open their account page on Auth. */
  openAccount(): Promise<void>;
  /** Accounts signed in here besides the one in use. */
  accounts(): Promise<OtherAccount[]>;
  switchAccount(id: string): Promise<void>;
  /** The organizations they're in: `state()`, and `subscribe()` to keep up. */
  readonly organizations: OrganizationsStore;
  /** Your database, as whoever is signed in. Needs `data` in the options. */
  readonly data: Data;
  /** Another of your databases, in the same way. */
  database(options: Omit<DataOptions, "token">): Data;
  /** Put a ready-made screen in an element of yours. */
  show<Name extends ScreenName>(name: Name, into: Element, options?: Screens[Name]): Shown<Name>;
  /** Stop listening, for a page that goes on without it. */
  close(): void;
  /** What the parts of the SDK share. */
  readonly source: SessionSource;
}

/** One of these for your whole app. */
export function createMultivrs(options: MultivrsOptions = {}): Multivrs {
  const inBrowser = typeof window !== "undefined";
  // A server only ever knows what it was told.
  const source = sessionFrom(
    inBrowser
      ? options
      : { basePath: options.basePath, initialSession: options.initialSession ?? null },
  );
  const stops: (() => void)[] = [];
  if (inBrowser) {
    source.language = options.language || document.documentElement.lang || "en";
    stops.push(joinFromLink(source));
    // A failed check leaves it loading; getToken() asks again.
    void source.load().catch(() => undefined);
  }
  const database = (settings: Omit<DataOptions, "token">) => dataFor(source, settings);

  return {
    get session() {
      return source.state();
    },
    subscribe(listener) {
      listener(source.state());
      return source.subscribe(() => listener(source.state()));
    },
    ready: () =>
      new Promise((resolve) => {
        const now = source.state();
        if (now.isLoaded) return resolve(now);
        const stop = source.subscribe(() => {
          if (!source.state().isLoaded) return;
          stop();
          resolve(source.state());
        });
      }),
    has: (needs) => allows({ org: source.state().organization }, needs),
    getToken: (wanted) => source.getToken(wanted),
    signIn: (wanted) => source.signIn(wanted),
    signUp: (wanted) => source.signIn({ ...wanted, signUp: true }),
    continueAsGuest: async () => void (await source.form.step("guest", {})),
    signInWithToken: (token) => source.form.step("token", { token }),
    signOut: (wanted) => source.signOut(wanted),
    openAccount: () => source.openAccount(),
    accounts: () => source.accounts(),
    switchAccount: (id) => source.switchTo(id),
    organizations: organizationsOf(source),
    get data() {
      if (!options.data)
        throw new Error("Multivrs: pass data: { url, key } to use your database here.");
      return database(options.data);
    },
    database,
    show: (name, into, given = {}) =>
      showScreen(name, into, given, {
        appearance: options.appearance,
        language: options.language,
        localization: options.localization,
        source,
      }),
    close() {
      for (const stop of stops) stop();
    },
    source,
  };
}
