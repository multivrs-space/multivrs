import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: { template: "%s · API routes", default: "API routes" } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
