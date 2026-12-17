import type { Metadata } from "next";
import { ComingSoonPage } from "@/components/marketing/ComingSoonPage";

export const metadata: Metadata = {
  title: "Build Web Apps · Multivrs",
  description: "Ship ultra-fast modern web applications on Multivrs global edge infrastructure.",
};

export default function BuildWebPage() {
  return <ComingSoonPage />;
}
