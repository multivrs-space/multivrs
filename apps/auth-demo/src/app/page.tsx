import Link from "next/link";
import { auth, paths } from "@/lib/auth";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ auth_error?: string }>;
}) {
  const [session, { auth_error: error }] = await Promise.all([auth(), searchParams]);
  return (
    <>
      <header className="wrap nav">
        <Link className="brand" href="/">
          <i>N</i>Northwind
        </Link>
        <nav className="row">
          {session ? (
            <Link className="btn primary" href="/dashboard">
              Dashboard
            </Link>
          ) : (
            <>
              <a className="btn" href={paths.signIn}>
                Sign in
              </a>
              <a className="btn primary" href={`${paths.signUp}?return_to=/dashboard`}>
                Get started
              </a>
            </>
          )}
        </nav>
      </header>
      <main className="wrap">
        {error ? <p className="notice">Sign-in didn&apos;t finish ({error}). Try again.</p> : null}
        <section className="hero">
          <div className="eyebrow">Multivrs Auth demo</div>
          <h1>Ship sign-in without building it.</h1>
          <p>
            This app has no auth code of its own. Sign-in, sign-up, passkeys, two-factor, Google and GitHub
            all run on Multivrs Auth; this app just checks a 60-second token on each request.
          </p>
          <div className="row">
            {session ? (
              <Link className="btn primary" href="/dashboard">
                Open your dashboard
              </Link>
            ) : (
              <>
                <a className="btn primary" href={`${paths.signUp}?return_to=/dashboard`}>
                  Create an account
                </a>
                <a className="btn" href={`${paths.signIn}?return_to=/dashboard`}>
                  I have an account
                </a>
              </>
            )}
          </div>
        </section>
      </main>
    </>
  );
}
