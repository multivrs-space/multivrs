"use bun";

import { initialSession } from "@multivrs/swift-rust";
import { redirect } from "swift-rust/router";
import { auth, paths } from "@/lib/auth";
import LiveSession from "./live-session";

export const metadata = { title: "Dashboard" };

// proxy.ts already sends signed-out people to sign in; this page checks too.
export default async function Dashboard() {
  const session = await auth();
  if (!session) redirect(`${paths.signIn}?return_to=/dashboard`);

  return (
    <>
      <h1>Dashboard</h1>
      <p>Only signed-in people can see this page.</p>
      <dl>
        <dt>User</dt>
        <dd>
          <code>{session.userId}</code>
        </dd>
        <dt>Session</dt>
        <dd>
          <code>{session.sessionId}</code>
        </dd>
      </dl>
      <h2>In the browser</h2>
      <LiveSession session={initialSession(session)} />
      <form method="post" action={paths.signOut}>
        <button className="button" type="submit">
          Sign out
        </button>
      </form>
    </>
  );
}
