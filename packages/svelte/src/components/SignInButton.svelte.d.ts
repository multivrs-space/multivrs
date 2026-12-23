import type { Component } from "svelte";
import type { HTMLButtonAttributes } from "svelte/elements";

/** A plain button that opens your sign-in page. Style it like any button. */
declare const SignInButton: Component<
  HTMLButtonAttributes & {
    /** Where to land after signing in. Default: the page they're on. */
    returnTo?: string;
  }
>;
export default SignInButton;
