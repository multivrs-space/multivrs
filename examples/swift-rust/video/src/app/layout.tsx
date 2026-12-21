import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: { template: "%s · Video", default: "Video" } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
