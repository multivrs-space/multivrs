import { type GuardContext, redirect } from "swift-rust/router";
import { type User, userFor } from "@/lib/session";

declare module "swift-rust/router" {
  interface RouteLocalsMap {
    user: User;
  }
}

// Runs before the loader and the page. Returning nothing lets the request through.
export default function guard(ctx: GuardContext) {
  const user = userFor(ctx.cookies.get("session"));
  if (!user) return redirect(`/sign-in?next=${encodeURIComponent(ctx.url.pathname)}`);
  ctx.locals.set("user", user);
}
