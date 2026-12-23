import {
  createMultivrs,
  type Multivrs,
  type MultivrsOptions,
  type Profile,
  type SessionState,
} from "@multivrs/js";
import { getContext, hasContext, onDestroy, setContext } from "svelte";
import { createSubscriber } from "svelte/reactivity";

const KEY = Symbol.for("multivrs");

/** Read a store in a template or an effect, and it runs again when that changes. */
export function reading<State>(store: {
  state(): State;
  subscribe(listener: () => void): () => void;
}): () => State {
  const follow = createSubscriber((changed) => store.subscribe(changed));
  return () => {
    follow();
    return store.state();
  };
}

/** Multivrs for this component and everything in it: call it once, in your root layout. */
export function provideMultivrs(options: MultivrsOptions = {}): Multivrs {
  const multivrs = createMultivrs(options);
  setContext(KEY, multivrs);
  onDestroy(() => multivrs.close());
  return multivrs;
}

/** What `provideMultivrs` made, inside a component. */
export function useMultivrs(): Multivrs {
  if (!hasContext(KEY)) {
    throw new Error("Multivrs: call provideMultivrs({ … }) in your root layout first.");
  }
  return getContext<Multivrs>(KEY);
}

export interface UseAuth
  extends Pick<
    Multivrs,
    | "continueAsGuest"
    | "getToken"
    | "has"
    | "openAccount"
    | "signIn"
    | "signInWithToken"
    | "signOut"
    | "signUp"
  > {
  /** False until it's known who is signed in. */
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  /** Signed in as a guest: a real user id, and no account yet. */
  readonly isGuest: boolean;
  readonly userId: string | null;
  readonly sessionId: string | null;
  /** The signed-in person's public profile, or null. */
  readonly user: Profile | null;
  /** The organization they're working in, or null. */
  readonly orgId: string | null;
  readonly orgSlug: string | null;
  /** Their role there: `admin`, `member` or one of your own. */
  readonly orgRole: string | null;
  /** The short names of the teams they're in there. */
  readonly orgTeams: string[];
  /** Which of your people it really is, while they're signed in as this user. */
  readonly actor: string | null;
  /** Why the last sign-in failed, such as "access_denied". */
  readonly error: string | null;
}

/**
 * Whether someone is signed in, and the actions to change that. Keep it whole
 * (`auth.userId`): values taken out of it stay as they were.
 */
export function useAuth(): UseAuth {
  const multivrs = useMultivrs();
  const session: () => SessionState = reading(multivrs.source);
  return {
    get actor() {
      return session().actor;
    },
    continueAsGuest: multivrs.continueAsGuest,
    get error() {
      return session().error;
    },
    getToken: multivrs.getToken,
    has(needs) {
      session();
      return multivrs.has(needs);
    },
    get isGuest() {
      return session().isGuest;
    },
    get isLoaded() {
      return session().isLoaded;
    },
    get isSignedIn() {
      return session().isSignedIn;
    },
    openAccount: multivrs.openAccount,
    get orgId() {
      return session().organization?.id ?? null;
    },
    get orgRole() {
      return session().organization?.role ?? null;
    },
    get orgSlug() {
      return session().organization?.slug ?? null;
    },
    get orgTeams() {
      return session().organization?.teams ?? [];
    },
    get sessionId() {
      return session().sessionId;
    },
    signIn: multivrs.signIn,
    signInWithToken: multivrs.signInWithToken,
    signOut: multivrs.signOut,
    signUp: multivrs.signUp,
    get user() {
      return session().user;
    },
    get userId() {
      return session().userId;
    },
  };
}
