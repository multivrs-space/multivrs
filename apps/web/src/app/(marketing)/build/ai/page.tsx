import type { Metadata } from "next";
import { ComingSoonPage } from "@/components/marketing/ComingSoonPage";

export const metadata: Metadata = {
  title: "Build AI Apps · Multivrs",
  description: "Deploy and scale full-stack autonomous AI applications on Multivrs.",
};

export default function BuildAiPage() {
  return <ComingSoonPage />;
}
