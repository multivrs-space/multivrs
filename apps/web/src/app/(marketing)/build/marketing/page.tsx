import type { Metadata } from "next";
import { ComingSoonPage } from "@/components/marketing/ComingSoonPage";

export const metadata: Metadata = {
  title: "Build Marketing Sites · Multivrs",
  description: "High-conversion, sub-millisecond marketing websites powered by edge rendering.",
};

export default function BuildMarketingPage() {
  return <ComingSoonPage />;
}
