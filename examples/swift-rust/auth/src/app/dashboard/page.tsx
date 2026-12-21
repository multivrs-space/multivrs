"use bun";

import { auth, currentUser, initialSession } from "@multivrs/swift-rust";
import Greeting from "./greeting";

export const metadata = { title: "Dashboard" };

// proxy.ts only lets signed-in people reach this page.
export default async function Dashboard() {
  const user = await currentUser();

  return (
    <main>
      <h1>Dashboard</h1>
      <p>From the server: signed in as {user?.email}</p>
      <Greeting session={initialSession(await auth())} />
      <form method="post" action="/api/auth/sign-out">
        <button type="submit">Sign out</button>
      </form>
    </main>
  );
}
