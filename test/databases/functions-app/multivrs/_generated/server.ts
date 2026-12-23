// Written by `multivrs-db`. Commit it, but don't change it.
import { createFunctions } from "@multivrs/data/server";
import type schema from "../schema";

export * from "@multivrs/data/server";

export const {
  query,
  mutation,
  action,
  internalQuery,
  internalMutation,
  internalAction,
  cron,
  http,
  onChange,
} = createFunctions<typeof schema>();
