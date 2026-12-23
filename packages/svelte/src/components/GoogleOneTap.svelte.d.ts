import type { Component } from "svelte";
import type { ScreenProps } from "./types";

/** Google's own prompt, for people signed in to Google. */
declare const GoogleOneTap: Component<ScreenProps<"google-one-tap">>;
export default GoogleOneTap;
