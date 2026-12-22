"use client";

import {
  type InitialSession,
  MultivrsProvider,
  UserButton,
  useAuth,
  useUser,
} from "@multivrs/swift-rust/react";
import { useState } from "react";

function Details() {
  const { isLoaded, getToken } = useAuth();
  const { user } = useUser();
  const [left, setLeft] = useState<number | null>(null);

  async function freshToken() {
    const token = await getToken();
    if (!token) return setLeft(null);
    const payload = token.split(".")[1] ?? "";
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    setLeft(Math.max(0, claims.exp - Math.floor(Date.now() / 1000)));
  }

  return (
    <dl>
      <dt>useUser()</dt>
      <dd>{isLoaded ? (user ? (user.email ?? "a guest") : "loading profile…") : "checking…"}</dd>
      <dt>getToken()</dt>
      <dd>
        {left === null ? "not asked yet" : `expires in ${left}s`}{" "}
        <button className="button" type="button" onClick={freshToken}>
          Get a fresh token
        </button>
      </dd>
    </dl>
  );
}

/** The same session, read in the browser with the React hooks. */
export default function LiveSession({ session }: { session: InitialSession | null }) {
  return (
    <MultivrsProvider initialSession={session}>
      <UserButton showName />
      <Details />
    </MultivrsProvider>
  );
}
