import { forbidden, type GuardContext, redirect } from "swift-rust/router";
import { userFor } from "@/lib/session";

export default function guard(ctx: GuardContext) {
  const user = userFor(ctx.cookies.get("session"));
  if (!user) return redirect(`/sign-in?next=${encodeURIComponent(ctx.url.pathname)}`);
  if (user.role !== "admin") return forbidden();
}
