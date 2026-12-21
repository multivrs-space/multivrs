import type { ReactNode } from "react";
import { Link } from "swift-rust/link";
import "./globals.css";

export const metadata = { title: { template: "%s · Guards", default: "Guards" } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav>
          <Link href="/">Home</Link>
          <Link href="/account">Account</Link>
          <Link href="/admin">Admin</Link>
        </nav>
        {children}
      </body>
    </html>
  );
}
