import type { ScreenName, Screens } from "@multivrs/js";

/** A screen's options, and the class and style of the element around it. */
export type ScreenProps<Name extends ScreenName> = Omit<Screens[Name], "className" | "style"> & {
  class?: string;
  style?: string;
};
