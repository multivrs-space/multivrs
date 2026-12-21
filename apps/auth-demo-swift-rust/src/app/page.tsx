"use bun";

import { auth, paths } from "@/lib/auth";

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
            <form method="post" action={paths.signOut}>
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
            <a className="button" href={`${paths.signIn}?return_to=/dashboard`}>
              Sign in
            </a>
            <a className="button" href={paths.signUp}>
              Sign up
            </a>
          </div>
        </>
      )}
    </>
  );
}
