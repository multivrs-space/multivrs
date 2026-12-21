import type { ReactNode } from "react";
import { Link } from "swift-rust/link";
import "./globals.css";

export const metadata = { title: { template: "%s · Routing", default: "Routing" } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav>
          <Link href="/">Home</Link>
          <Link href="/blog">Blog</Link>
          <Link href="/docs/guides/setup">Docs</Link>
          <Link href="/pricing">Pricing</Link>
          <Link href="/nowhere">Missing page</Link>
        </nav>
        {children}
      </body>
    </html>
  );
}
