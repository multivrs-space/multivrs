"use client";

import { type InitialSession, MultivrsProvider, useUser } from "@multivrs/swift-rust/react";

function Email() {
  const { user } = useUser();
  return <p>From the browser: {user ? `signed in as ${user.email}` : "loading…"}</p>;
}

/** The same person, read in the browser with a React hook. */
export default function Greeting({ session }: { session: InitialSession | null }) {
  return (
    <MultivrsProvider initialSession={session}>
      <Email />
    </MultivrsProvider>
  );
}
