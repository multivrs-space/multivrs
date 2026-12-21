import type { ReactNode } from "react";
import { Geist, GeistMono } from "swift-rust/font/google";
import "./globals.css";

// Each call adds the font from Google Fonts to the page and a CSS variable for it.
const sans = Geist({ subsets: ["latin"], variable: true });
const mono = GeistMono({ subsets: ["latin"], variable: true });

export const metadata = { title: "Fonts" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable ?? ""} ${mono.variable ?? ""}`.trim()}>
      <body>{children}</body>
    </html>
  );
}
