import type { Metadata } from "next";
import { ComingSoonPage } from "@/components/marketing/ComingSoonPage";

export const metadata: Metadata = {
  title: "Build Commerce · Multivrs",
  description: "Next-generation high-speed headless commerce on the edge.",
};

export default function BuildCommercePage() {
  return <ComingSoonPage />;
}
