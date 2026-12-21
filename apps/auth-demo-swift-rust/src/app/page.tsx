"use bun";

import { auth } from "@multivrs/swift-rust";

export default async function Home() {
  const session = await auth();

  return (
    <>
      <h1>Multivrs Auth with swift-rust</h1>
      {session ? (
        <>
          <p>
            You're signed in as <code>{session.userId}</code>.
          </p>
          <div className="actions">
            <a className="button" href="/dashboard">
              Open your dashboard
            </a>
            <form method="post" action="/api/auth/sign-out">
              <button className="button" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </>
      ) : (
        <>
          <p>Sign in or create an account on pages hosted by Multivrs Auth.</p>
          <div className="actions">
            <a className="button" href="/api/auth/sign-in?return_to=/dashboard">
              Sign in
            </a>
            <a className="button" href="/api/auth/sign-up">
              Sign up
            </a>
          </div>
        </>
      )}
    </>
  );
}
