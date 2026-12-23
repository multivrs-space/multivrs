import type { Component } from "svelte";
import type { ScreenProps } from "./types";

/** Their account: profile, password, passkeys, sessions. */
declare const UserProfile: Component<ScreenProps<"user-profile">>;
export default UserProfile;
