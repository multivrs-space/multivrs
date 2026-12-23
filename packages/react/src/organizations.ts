"use client";

import { type Organizations, organizationsOf } from "@multivrs/auth/browser";
import { useSyncExternalStore } from "react";
import { useMultivrs } from "./provider";

export {
  forgetInvitation,
  joinFromLink,
  joinNow,
  type MyInvitation,
  type MyOrganization,
  type OrganizationSuggestion,
  organizationsChanged,
} from "@multivrs/auth/browser";
export type UseOrganizations = Organizations;

/** The organizations they're in, and moving between them. */
export function useOrganizations(): UseOrganizations {
  const store = organizationsOf(useMultivrs().source);
  return useSyncExternalStore(store.subscribe, store.state, store.state);
}
