import {
  MultivrsProvider,
  OrganizationProfile,
  OrganizationSwitcher,
  SignedIn,
  SignedOut,
  SignIn,
  SignInButton,
  SignOutButton,
  SignUpButton,
  UserButton,
  useAuth,
  useUser,
} from "@multivrs/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";

function Account() {
  const { user } = useUser();
  const { getToken, sessionId } = useAuth();
  const [expires, setExpires] = useState<string | null>(null);

  // A token for your own API or the Multivrs data API. It's renewed for you.
  async function freshToken() {
    const token = await getToken();
    if (!token) return setExpires("signed out");
    const claims = JSON.parse(
      atob(token.split(".")[1] ?? "")
        .replace(/-/g, "+")
        .replace(/_/g, "/"),
    );
    setExpires(new Date(claims.exp * 1000).toLocaleTimeString());
  }

  return (
    <>
      <UserButton showName links={[{ label: "Settings", href: "/settings" }]} />
      <OrganizationSwitcher />
      <p>
        Signed in as <strong>{user?.email ?? user?.username ?? "…"}</strong>
      </p>
      <p>
        Session <code>{sessionId}</code>
      </p>
      <button type="button" onClick={freshToken}>
        Get a fresh token
      </button>
      <SignOutButton />
      {expires && <p>Token valid until {expires}</p>}
      <OrganizationProfile />
    </>
  );
}

function App() {
  const { isLoaded, error } = useAuth();
  if (window.location.pathname === "/sign-in") return <SignIn />;
  return (
    <main>
      <h1>Multivrs Auth with React</h1>
      {!isLoaded && <p>Checking…</p>}
      {error && <p>Sign-in didn't finish: {error}</p>}
      <SignedOut>
        <p>No server here: the browser signs in with Multivrs Auth itself.</p>
        <SignInButton />
        <SignUpButton />
      </SignedOut>
      <SignedIn>
        <Account />
      </SignedIn>
    </main>
  );
}

const issuer = process.env.BUN_PUBLIC_MULTIVRS_AUTH_ISSUER;
const clientId = process.env.BUN_PUBLIC_MULTIVRS_AUTH_CLIENT_ID;
const root = createRoot(document.getElementById("root") as HTMLElement);
root.render(
  issuer && clientId ? (
    <MultivrsProvider issuer={issuer} clientId={clientId} signInUrl="/sign-in">
      <App />
    </MultivrsProvider>
  ) : (
    <main>Copy .env.example to .env.local and fill in your Auth app's issuer and client id.</main>
  ),
);
