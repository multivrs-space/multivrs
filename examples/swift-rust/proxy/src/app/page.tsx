"use bun";

import { Link } from "swift-rust/link";

// The proxy sends everyone who opens / to /en or /fr, so this page only shows
// if the proxy is removed. "use bun" renders it per request, which is what
// lets the proxy run for each visitor.
export default function Home() {
  return (
    <main>
      <h1>Pick a language</h1>
      <p>
        <Link href="/en">English</Link> · <Link href="/fr">Français</Link>
      </p>
    </main>
  );
}
