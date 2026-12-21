import Link from "next/link";
import { redirect } from "next/navigation";
import { auth, currentUser, issuer, paths } from "@/lib/auth";
import { LiveSession } from "./live-session";

const when = (value: string | number | null | undefined) => {
  if (value === null || value === undefined) return "—";
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
};

export default async function Dashboard() {
  // The proxy already sent signed-out people to sign in; this is the second check.
  const session = await auth();
  if (!session) redirect(`${paths.signIn}?return_to=/dashboard`);
  const user = await currentUser();
  const name = user?.name || user?.email || session.userId;
  const initial = name.slice(0, 1).toUpperCase();
  const secondsLeft = Math.max(0, Number(session.claims.exp) - Math.floor(Date.now() / 1000));

  return (
    <>
      <header className="wrap nav">
        <Link className="brand" href="/">
          <i>N</i>Northwind
        </Link>
        <nav className="row">
          <a className="btn" href={`${issuer}/account`}>
            Manage account
          </a>
          <form method="post" action={paths.signOut}>
            <button className="btn" type="submit">
              Sign out
            </button>
          </form>
        </nav>
      </header>
      <main className="wrap">
        <div className="page-title">
          <h1>Dashboard</h1>
          <p>Only signed-in people can see this page.</p>
        </div>
        <div className="grid">
          <section className="card">
            <h2>Signed in as</h2>
            <div className="who">
              {user?.image_url ? (
                // biome-ignore lint/performance/noImgElement: remote avatar from the auth provider
                <img className="avatar" src={user.image_url} alt="" referrerPolicy="no-referrer" />
              ) : (
                <div className="avatar">{initial}</div>
              )}
              <div>
                <div style={{ fontWeight: 600 }}>{user?.name || "No name yet"}</div>
                <div style={{ color: "var(--text-2)", fontSize: 14 }}>
                  {user?.email}{" "}
                  {user?.email_verified ? <span className="good">· verified</span> : null}
                </div>
              </div>
            </div>
          </section>
          <LiveSession />
          <section className="card">
            <h2>Session</h2>
            <dl>
              <dt>User</dt>
              <dd>{session.userId}</dd>
              <dt>Session</dt>
              <dd>{session.sessionId}</dd>
              <dt>Token expires</dt>
              <dd>in {secondsLeft}s (refreshed automatically)</dd>
            </dl>
          </section>
          <section className="card">
            <h2>From the users API</h2>
            <dl>
              <dt>Joined</dt>
              <dd>{when(user?.created_at)}</dd>
              <dt>Last active</dt>
              <dd>{when(user?.last_active_at)}</dd>
              <dt>Sign-in methods</dt>
              <dd>
                {user && "identities" in user
                  ? (user.identities as { kind: string }[])
                      .map((identity) => identity.kind)
                      .join(", ") || "email code"
                  : "—"}
              </dd>
            </dl>
          </section>
          <section className="card wide">
            <h2>Access token claims</h2>
            <pre>{JSON.stringify(session.claims, null, 2)}</pre>
          </section>
        </div>
      </main>
    </>
  );
}
