import type { Multivrs, Organizations, OtherAccount, Profile, SignInOptions } from "@multivrs/js";
import { type ComputedRef, computed, type Ref, shallowRef, watch } from "vue";
import { refTo, useMultivrs, useSession } from "./plugin";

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
  isLoaded: ComputedRef<boolean>;
  isSignedIn: ComputedRef<boolean>;
  /** Signed in as a guest: a real user id, and no account yet. */
  isGuest: ComputedRef<boolean>;
  userId: ComputedRef<string | null>;
  sessionId: ComputedRef<string | null>;
  /** The organization they're working in, or null. */
  orgId: ComputedRef<string | null>;
  orgSlug: ComputedRef<string | null>;
  /** Their role there: `admin`, `member` or one of your own. */
  orgRole: ComputedRef<string | null>;
  /** The short names of the teams they're in there. */
  orgTeams: ComputedRef<string[]>;
  /** Which of your people it really is, while they're signed in as this user. */
  actor: ComputedRef<string | null>;
  /** Why the last sign-in failed, such as "access_denied". */
  error: ComputedRef<string | null>;
}

/** Whether someone is signed in, and the actions to change that. */
export function useAuth(): UseAuth {
  const multivrs = useMultivrs();
  const session = useSession();
  return {
    actor: computed(() => session.value.actor),
    continueAsGuest: multivrs.continueAsGuest,
    error: computed(() => session.value.error),
    getToken: multivrs.getToken,
    has(needs) {
      // Read, so a template that asks is drawn again when it changes.
      void session.value;
      return multivrs.has(needs);
    },
    isGuest: computed(() => session.value.isGuest),
    isLoaded: computed(() => session.value.isLoaded),
    isSignedIn: computed(() => session.value.isSignedIn),
    openAccount: multivrs.openAccount,
    orgId: computed(() => session.value.organization?.id ?? null),
    orgRole: computed(() => session.value.organization?.role ?? null),
    orgSlug: computed(() => session.value.organization?.slug ?? null),
    orgTeams: computed(() => session.value.organization?.teams ?? []),
    sessionId: computed(() => session.value.sessionId),
    signIn: multivrs.signIn,
    signInWithToken: multivrs.signInWithToken,
    signOut: multivrs.signOut,
    signUp: multivrs.signUp,
    userId: computed(() => session.value.userId),
  };
}

/** The signed-in person's public profile, or null. */
export function useUser(): {
  isLoaded: ComputedRef<boolean>;
  isSignedIn: ComputedRef<boolean>;
  user: ComputedRef<Profile | null>;
} {
  const session = useSession();
  return {
    isLoaded: computed(() => session.value.isLoaded),
    isSignedIn: computed(() => session.value.isSignedIn),
    user: computed(() => session.value.user),
  };
}

/** The organizations they're in, and moving between them. */
export function useOrganizations(): Readonly<Ref<Organizations>> {
  return refTo(useMultivrs().organizations);
}

/** For people with several accounts in one browser. */
export function useAccounts(): {
  /** Accounts signed in here besides the one in use. */
  others: Readonly<Ref<OtherAccount[]>>;
  switchTo(id: string): Promise<void>;
  /** Sign in to one more, keeping this one a click away. */
  add(options?: SignInOptions): Promise<void>;
} {
  const multivrs = useMultivrs();
  const session = useSession();
  const others = shallowRef<OtherAccount[]>([]);
  if (typeof window !== "undefined") {
    watch(
      () => session.value.userId,
      async (userId, _, onCleanup) => {
        let gone = false;
        onCleanup(() => {
          gone = true;
        });
        const found = userId ? await multivrs.accounts().catch(() => []) : [];
        if (!gone) others.value = found;
      },
      { immediate: true },
    );
  }
  return {
    add: (options) => multivrs.signIn({ ...options, addAccount: true }),
    others,
    switchTo: multivrs.switchAccount,
  };
}
