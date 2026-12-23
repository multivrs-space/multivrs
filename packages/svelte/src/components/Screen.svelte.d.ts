import type { Component } from "svelte";

/** One of the ready-made screens, in an element of its own. */
declare const Screen: Component<Record<string, unknown> & { name: string }>;
export default Screen;
