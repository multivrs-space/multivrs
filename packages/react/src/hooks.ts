"use client";

import { useMemo } from "react";
import { useMultivrs, useSessionState } from "./provider";
import type { Profile, SignInOptions, SignOutOptions } from "./session";

export interface UseAuth {
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null;
  sessionId: string | null;
  /** Why the last sign-in failed, such as "access_denied". */
  error: string | null;
  /** A fresh access token for Multivrs APIs or your own, or null. */
  getToken(): Promise<string | null>;
  signIn(options?: SignInOptions): Promise<void>;
  signUp(options?: SignInOptions): Promise<void>;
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
      getToken: () => source.getToken(),
      signIn: (options?: SignInOptions) => source.signIn(options),
      signUp: (options?: SignInOptions) => source.signIn({ ...options, signUp: true }),
      signOut: (options?: SignOutOptions) => source.signOut(options),
      openAccount: () => source.openAccount(),
    }),
    [source],
  );
  return {
    isLoaded: state.isLoaded,
    isSignedIn: state.isSignedIn,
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
