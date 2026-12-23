"use client";

import { allows } from "@multivrs/auth";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useAuth } from "./hooks";
import { useSessionState } from "./provider";
import type { SessionState } from "./session";
import { useWords } from "./words";

/** Shown only to signed-in people, once that's known. */
export function SignedIn({ children }: { children?: ReactNode }) {
  const { isLoaded, isSignedIn } = useSessionState();
  return isLoaded && isSignedIn ? children : null;
}

/** Shown only to signed-out people, once that's known. */
export function SignedOut({ children }: { children?: ReactNode }) {
  const { isLoaded, isSignedIn } = useSessionState();
  return isLoaded && !isSignedIn ? children : null;
}

/**
 * Shown only to signed-in people who pass `condition`, with something else for
 * the rest. It hides things; your server still has to check who is asking.
 */
export function Protect({
  children,
  fallback = null,
  guests = true,
  role,
  permission,
  team,
  condition,
}: {
  children?: ReactNode;
  /** For everyone else, once that's known. */
  fallback?: ReactNode;
  /** Whether guests, who have no account yet, count. */
  guests?: boolean;
  /** Their role in the organization they're working in, such as `admin`. */
  role?: string;
  /** What their role there has to allow, such as `invoices:write`. */
  permission?: string;
  /** The short name of a team they're in there, such as `design`. */
  team?: string;
  condition?: (session: SessionState) => boolean;
}) {
  const session = useSessionState();
  if (!session.isLoaded) return null;
  const allowed =
    session.isSignedIn &&
    (guests || !session.isGuest) &&
    ((!role && !permission && !team) ||
      allows({ org: session.organization }, { role, permission, team })) &&
    (condition?.(session) ?? true);
  return allowed ? children : fallback;
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  /** Where to land after signing in. Default: the page they're on. */
  returnTo?: string;
};

/** A plain button that opens your sign-in page. Style it like any button. */
export function SignInButton({ children, onClick, returnTo, ...props }: ButtonProps) {
  const { signIn } = useAuth();
  const t = useWords();
  return (
    <button
      type="button"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void signIn({ returnTo });
      }}
    >
      {children ?? t("Sign in")}
    </button>
  );
}

/** A plain button that opens your sign-up page. */
export function SignUpButton({ children, onClick, returnTo, ...props }: ButtonProps) {
  const { signUp } = useAuth();
  const t = useWords();
  return (
    <button
      type="button"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void signUp({ returnTo });
      }}
    >
      {children ?? t("Create an account")}
    </button>
  );
}

/** A plain button that signs out everywhere. */
export function SignOutButton({
  children,
  onClick,
  redirectTo,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { redirectTo?: string }) {
  const { signOut } = useAuth();
  const t = useWords();
  return (
    <button
      type="button"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void signOut({ redirectTo });
      }}
    >
      {children ?? t("Sign out")}
    </button>
  );
}
