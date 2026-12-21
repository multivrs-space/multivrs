import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  metadataBase: new URL("https://example.com"),
  title: { template: "%s · Acme", default: "Acme" },
  description: "Acme makes rockets for small teams.",
  openGraph: { siteName: "Acme", type: "website" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
