// Written by `multivrs-db`. Commit it, but don't change it.
import { type ReferencesTo, references } from "@multivrs/data/server";
import type * as file0 from "../admin/outside";
import type * as file1 from "../articles";
import type * as file2 from "../events";
import type * as file3 from "../messages";
import type * as file4 from "../numbers";

/** Your functions, for your app to call. */
export const api = references<{
  admin: {
    outside: ReferencesTo<typeof file0, "public">;
  };
  articles: ReferencesTo<typeof file1, "public">;
  events: ReferencesTo<typeof file2, "public">;
  messages: ReferencesTo<typeof file3, "public">;
  numbers: ReferencesTo<typeof file4, "public">;
}>();

/** The ones only your other functions can call. */
export const internal = references<{
  admin: {
    outside: ReferencesTo<typeof file0, "internal">;
  };
  articles: ReferencesTo<typeof file1, "internal">;
  events: ReferencesTo<typeof file2, "internal">;
  messages: ReferencesTo<typeof file3, "internal">;
  numbers: ReferencesTo<typeof file4, "internal">;
}>();
