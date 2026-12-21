import { MultivrsProvider } from "@multivrs/nextjs/react";
import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const geist = localFont({
  src: "../fonts/geist-latin.woff2",
  variable: "--font-geist",
  weight: "100 900",
});

export const metadata: Metadata = {
  title: "Northwind · Auth demo",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={geist.variable}>
      <body>
        {/* Client components read the session through /api/auth/session. */}
        <MultivrsProvider>{children}</MultivrsProvider>
      </body>
    </html>
  );
}
