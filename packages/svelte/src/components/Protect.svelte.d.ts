import type { Needs, SessionState } from "@multivrs/js";
import type { Component, Snippet } from "svelte";

/** Shown only to signed-in people who pass, with `fallback` for the rest. It hides things; your server still has to check. */
declare const Protect: Component<
  Needs & {
    /** Anything else to ask of the session. */
    condition?: (session: SessionState) => boolean;
    /** Whether guests, who have no account yet, count. Default: true. */
    guests?: boolean;
    children?: Snippet;
    fallback?: Snippet;
  }
>;
export default Protect;
