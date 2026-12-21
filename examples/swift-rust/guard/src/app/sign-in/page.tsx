"use bun";

import { useRouteRequest } from "swift-rust/router";

export const metadata = { title: "Sign in" };

export default function SignInPage() {
  const next = String(useRouteRequest()?.searchParams.next ?? "/account");
  return (
    <main>
      <h1>Sign in</h1>
      <form method="post" action="/sign-in/submit">
        <input type="hidden" name="next" value={next} />
        <button type="submit" name="as" value="member">
          Sign in as a member
        </button>{" "}
        <button type="submit" name="as" value="admin">
          Sign in as an admin
        </button>
      </form>
    </main>
  );
}
