import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: { template: "%s · Forms", default: "Forms" } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
