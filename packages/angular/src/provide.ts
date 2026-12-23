import {
  computed,
  DestroyRef,
  type EnvironmentProviders,
  effect,
  InjectionToken,
  inject,
  makeEnvironmentProviders,
  type Signal,
  signal,
} from "@angular/core";
import { allows } from "@multivrs/auth";
import {
  createMultivrs,
  type Multivrs,
  type MultivrsOptions,
  type Needs,
  type Organizations,
  type OtherAccount,
  type Profile,
  type SignInOptions,
} from "@multivrs/js";

const MULTIVRS = new InjectionToken<Multivrs>("Multivrs");

/** Multivrs for your app, among the providers of `bootstrapApplication`. */
export function provideMultivrs(options: MultivrsOptions = {}): EnvironmentProviders {
  return makeEnvironmentProviders([
    {
      provide: MULTIVRS,
      useFactory: () => {
        const multivrs = createMultivrs(options);
        inject(DestroyRef).onDestroy(() => multivrs.close());
        return multivrs;
      },
    },
  ]);
}

/** The Multivrs of this app. */
export function injectMultivrs(): Multivrs {
  const found = inject(MULTIVRS, { optional: true });
  if (!found) throw new Error("Multivrs: add provideMultivrs({ … }) to your app's providers.");
  return found;
}

/** A signal of what a store says, until whoever asked is destroyed. */
export function signalOf<State>(store: {
  state(): State;
  subscribe(listener: () => void): () => void;
}): Signal<State> {
  const now = signal(store.state());
  inject(DestroyRef).onDestroy(store.subscribe(() => now.set(store.state())));
  return now.asReadonly();
}

export interface InjectAuth
  extends Pick<
    Multivrs,
    | "continueAsGuest"
    | "getToken"
    | "openAccount"
    | "signIn"
    | "signInWithToken"
    | "signOut"
    | "signUp"
  > {
  /** False until it's known who is signed in. */
  isLoaded: Signal<boolean>;
  isSignedIn: Signal<boolean>;
  /** Signed in as a guest: a real user id, and no account yet. */
  isGuest: Signal<boolean>;
  userId: Signal<string | null>;
  sessionId: Signal<string | null>;
  /** The signed-in person's public profile, or null. */
  user: Signal<Profile | null>;
  /** The organization they're working in, or null. */
  orgId: Signal<string | null>;
  orgSlug: Signal<string | null>;
  /** Their role there: `admin`, `member` or one of your own. */
  orgRole: Signal<string | null>;
  /** The short names of the teams they're in there. */
  orgTeams: Signal<string[]>;
  /** Which of your people it really is, while they're signed in as this user. */
  actor: Signal<string | null>;
  /** Why the last sign-in failed, such as "access_denied". */
  error: Signal<string | null>;
  /** Whether they may do something in their organization. Your server still checks. */
  has(needs: Needs): boolean;
}

/** Whether someone is signed in, as signals, and the actions to change that. */
export function injectAuth(): InjectAuth {
  const multivrs = injectMultivrs();
  const session = signalOf(multivrs.source);
  return {
    actor: computed(() => session().actor),
    continueAsGuest: multivrs.continueAsGuest,
    error: computed(() => session().error),
    getToken: multivrs.getToken,
    has: (needs) => allows({ org: session().organization }, needs),
    isGuest: computed(() => session().isGuest),
    isLoaded: computed(() => session().isLoaded),
    isSignedIn: computed(() => session().isSignedIn),
    openAccount: multivrs.openAccount,
    orgId: computed(() => session().organization?.id ?? null),
    orgRole: computed(() => session().organization?.role ?? null),
    orgSlug: computed(() => session().organization?.slug ?? null),
    orgTeams: computed(() => session().organization?.teams ?? []),
    sessionId: computed(() => session().sessionId),
    signIn: multivrs.signIn,
    signInWithToken: multivrs.signInWithToken,
    signOut: multivrs.signOut,
    signUp: multivrs.signUp,
    user: computed(() => session().user),
    userId: computed(() => session().userId),
  };
}

/** The organizations they're in, and moving between them. */
export const injectOrganizations = (): Signal<Organizations> =>
  signalOf(injectMultivrs().organizations);

/** For people with several accounts in one browser. */
export function injectAccounts(): {
  /** Accounts signed in here besides the one in use. */
  others: Signal<OtherAccount[]>;
  switchTo(id: string): Promise<void>;
  /** Sign in to one more, keeping this one a click away. */
  add(options?: SignInOptions): Promise<void>;
} {
  const multivrs = injectMultivrs();
  const { userId } = injectAuth();
  const others = signal<OtherAccount[]>([]);
  effect((onCleanup) => {
    let gone = false;
    onCleanup(() => {
      gone = true;
    });
    const show = (found: OtherAccount[]) => {
      if (!gone) others.set(found);
    };
    if (userId()) multivrs.accounts().then(show, () => show([]));
    else show([]);
  });
  return {
    add: (options) => multivrs.signIn({ ...options, addAccount: true }),
    others: others.asReadonly(),
    switchTo: multivrs.switchAccount,
  };
}

/**
 * For a route only signed-in people may open: `canActivate: [signedInGuard]`.
 * Anyone else is sent to sign in and comes back to it. Your server still has
 * to check who is asking for the data on it.
 */
export async function signedInGuard(_route?: unknown, going?: { url: string }): Promise<boolean> {
  const multivrs = injectMultivrs();
  if (typeof window === "undefined") return multivrs.session.isSignedIn;
  const session = await multivrs.ready();
  if (session.isSignedIn) return true;
  await multivrs.signIn({ returnTo: going?.url });
  return false;
}
