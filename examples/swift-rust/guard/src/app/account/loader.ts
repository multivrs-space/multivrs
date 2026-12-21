import type { LoaderContext } from "swift-rust/router";

export default function loader(ctx: LoaderContext) {
  // The guard has already checked the session and left the user here.
  return { user: ctx.locals.get("user") };
}
