"use bun";
"use guard";

import { useLoaderData } from "swift-rust/router";
import type loader from "./loader";

export default function AccountPage() {
  const { user } = useLoaderData<typeof loader>();
  return (
    <main>
      <h1>Account</h1>
      <p>
        Signed in as {user?.name} ({user?.role}).
      </p>
      <form method="post" action="/sign-out">
        <button type="submit">Sign out</button>
      </form>
    </main>
  );
}
