import type { Component } from "svelte";
import type { ScreenProps } from "./types";

/** Their picture, with a menu: manage account, sign out. */
declare const UserButton: Component<ScreenProps<"user-button">>;
export default UserButton;
