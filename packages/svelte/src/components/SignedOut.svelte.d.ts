import type { Component, Snippet } from "svelte";

/** Shown only to signed-out people, once that's known. */
declare const SignedOut: Component<{ children?: Snippet }>;
export default SignedOut;
