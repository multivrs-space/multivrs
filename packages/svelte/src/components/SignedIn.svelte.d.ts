import type { Component, Snippet } from "svelte";

/** Shown only to signed-in people, once that's known. */
declare const SignedIn: Component<{ children?: Snippet }>;
export default SignedIn;
