"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useAuth } from "./hooks";
import { useSessionState } from "./provider";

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

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  /** Where to land after signing in. Default: the page they're on. */
  returnTo?: string;
};

/** A plain button that opens your sign-in page. Style it like any button. */
export function SignInButton({ children, onClick, returnTo, ...props }: ButtonProps) {
  const { signIn } = useAuth();
  return (
    <button
      type="button"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void signIn({ returnTo });
      }}
    >
      {children ?? "Sign in"}
    </button>
  );
}

/** A plain button that opens your sign-up page. */
export function SignUpButton({ children, onClick, returnTo, ...props }: ButtonProps) {
  const { signUp } = useAuth();
  return (
    <button
      type="button"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void signUp({ returnTo });
      }}
    >
      {children ?? "Create an account"}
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
  return (
    <button
      type="button"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void signOut({ redirectTo });
      }}
    >
      {children ?? "Sign out"}
    </button>
  );
}
