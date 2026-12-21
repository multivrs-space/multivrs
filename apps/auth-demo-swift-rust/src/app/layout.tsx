import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: { template: "%s · Auth demo", default: "Multivrs Auth with swift-rust" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <main className="page">{children}</main>;
}
