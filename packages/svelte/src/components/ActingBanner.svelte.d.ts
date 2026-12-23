import type { Component } from "svelte";
import type { ScreenProps } from "./types";

/** Says so while one of your people is signed in as somebody else. */
declare const ActingBanner: Component<ScreenProps<"acting-banner">>;
export default ActingBanner;
