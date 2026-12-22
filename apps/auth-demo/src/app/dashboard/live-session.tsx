"use client";

import { UserButton, useAuth, useUser } from "@multivrs/nextjs/react";
import { useState } from "react";

/** The same session, read in the browser with the React hooks. */
export function LiveSession() {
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
    <section className="card">
      <h2>In the browser</h2>
      <UserButton multipleAccounts showName />
      <dl>
        <dt>useUser()</dt>
        <dd>{isLoaded ? (user ? (user.email ?? "a guest") : "loading profile…") : "checking…"}</dd>
        <dt>getToken()</dt>
        <dd>{left === null ? "not asked yet" : `expires in ${left}s`}</dd>
      </dl>
      <button className="btn" type="button" onClick={freshToken}>
        Get a fresh token
      </button>
    </section>
  );
}
