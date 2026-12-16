/**
 * Loaded before the database tests: Next.js supplies "server-only" itself, so
 * outside Next it is an empty module here.
 */
import { plugin } from "bun";

plugin({
  name: "server-only",
  setup(build) {
    build.module("server-only", () => ({ exports: {}, loader: "object" }));
  },
});
