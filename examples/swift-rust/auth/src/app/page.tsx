"use bun";

import { auth } from "@multivrs/swift-rust";

export default async function Home() {
  const session = await auth();

  if (session) {
    return (
      <main>
        <h1>You're signed in</h1>
        <p>
          <a href="/dashboard">Open your dashboard</a>
        </p>
      </main>
    );
  }

  return (
    <main>
      <h1>Welcome</h1>
      <p>Sign in to see your dashboard.</p>
      <div className="actions">
        <a href="/api/auth/sign-in?return_to=/dashboard">Sign in</a>
        <a href="/api/auth/sign-up?return_to=/dashboard">Create an account</a>
      </div>
    </main>
  );
}
