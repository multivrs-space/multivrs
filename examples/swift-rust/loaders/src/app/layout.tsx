import type { ReactNode } from "react";
import { Link } from "swift-rust/link";
import "./globals.css";

export const metadata = { title: { template: "%s · Loaders", default: "Loaders" } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav>
          <Link href="/">Books</Link>
          <Link href="/books/dune">Dune</Link>
          <Link href="/books/unknown">Unknown book</Link>
        </nav>
        {children}
      </body>
    </html>
  );
}
