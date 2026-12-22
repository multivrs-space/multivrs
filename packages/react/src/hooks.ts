"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useMultivrs, useSessionState } from "./provider";
import type {
  FlowResult,
  OtherAccount,
  Profile,
  SignInOptions,
  SignOutOptions,
  TokenOptions,
} from "./session";

export interface UseAuth {
  isLoaded: boolean;
  isSignedIn: boolean;
  /** Signed in as a guest: a real user id, and no account yet. */
  isGuest: boolean;
  userId: string | null;
  sessionId: string | null;
  /** Why the last sign-in failed, such as "access_denied". */
  error: string | null;
  /**
   * A fresh access token for Multivrs APIs or your own, or null. With
   * `template`, one for another service, made as your dashboard says.
   */
  getToken(options?: TokenOptions): Promise<string | null>;
  signIn(options?: SignInOptions): Promise<void>;
  signUp(options?: SignInOptions): Promise<void>;
  /** Go on without an account. Signing up later keeps their user id. */
  continueAsGuest(): Promise<void>;
  /** Sign in with a token your server made with `users.createSignInToken`. */
  signInWithToken(token: string): Promise<FlowResult>;
  signOut(options?: SignOutOptions): Promise<void>;
  /** Open their account page on Auth: profile, password, passkeys, sessions. */
  openAccount(): Promise<void>;
}

/** Whether someone is signed in, and the actions to change that. */
export function useAuth(): UseAuth {
  const { source } = useMultivrs();
  const state = useSessionState();
  const actions = useMemo(
    () => ({
      getToken: (options?: TokenOptions) => source.getToken(options),
      signIn: (options?: SignInOptions) => source.signIn(options),
      signUp: (options?: SignInOptions) => source.signIn({ ...options, signUp: true }),
      continueAsGuest: async () => void (await source.form.step("guest", {})),
      signInWithToken: (token: string) => source.form.step("token", { token }),
      signOut: (options?: SignOutOptions) => source.signOut(options),
      openAccount: () => source.openAccount(),
    }),
    [source],
  );
  return {
    isLoaded: state.isLoaded,
    isSignedIn: state.isSignedIn,
    isGuest: state.isGuest,
    userId: state.userId,
    sessionId: state.sessionId,
    error: state.error,
    ...actions,
  };
}

/** The signed-in person's public profile, or null. */
export function useUser(): { isLoaded: boolean; isSignedIn: boolean; user: Profile | null } {
  const { isLoaded, isSignedIn, user } = useSessionState();
  return { isLoaded, isSignedIn, user };
}

export interface UseAccounts {
  /** Accounts signed in here besides the one in use. */
  others: OtherAccount[];
  switchTo(id: string): Promise<void>;
  /** Sign in to one more, keeping this one a click away. */
  add(options?: SignInOptions): Promise<void>;
}

/** For people with several accounts in one browser. */
export function useAccounts(): UseAccounts {
  const { source } = useMultivrs();
  const { userId } = useSessionState();
  const [others, setOthers] = useState<OtherAccount[]>([]);
  useEffect(() => {
    if (!userId) return setOthers([]);
    let gone = false;
    source.accounts().then(
      (found) => !gone && setOthers(found),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [source, userId]);
  const switchTo = useCallback((id: string) => source.switchTo(id), [source]);
  const add = useCallback(
    (options?: SignInOptions) => source.signIn({ ...options, addAccount: true }),
    [source],
  );
  return { others, switchTo, add };
}
