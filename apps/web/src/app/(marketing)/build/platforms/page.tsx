import type { Metadata } from "next";
import { ComingSoonPage } from "@/components/marketing/ComingSoonPage";

export const metadata: Metadata = {
  title: "Build Multi-Tenant Platforms · Multivrs",
  description: "Enterprise multi-tenant platforms with dynamic domain routing and isolated workspace compute.",
};

export default function BuildPlatformsPage() {
  return <ComingSoonPage />;
}
