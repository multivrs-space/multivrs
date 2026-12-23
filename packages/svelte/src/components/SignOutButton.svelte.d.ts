import type { Component } from "svelte";
import type { HTMLButtonAttributes } from "svelte/elements";

/** A plain button that signs out. */
declare const SignOutButton: Component<
  HTMLButtonAttributes & {
    /** Where to go afterwards. */
    redirectTo?: string;
  }
>;
export default SignOutButton;
