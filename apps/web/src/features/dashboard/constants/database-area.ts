import {
  LiveCloud,
  LiveDatabase,
  LiveLayoutGrid,
  LiveZap,
} from "@/components/icons/animated";

/** The section that holds the three below, at `/[username]/[scope]/database`. */
export const DATABASE_AREA_SLUG = "database";
export const DATABASE_AREA_NAME = "Multivrs Database";

/** Its pages, as the side panel lists them. */
export const DATABASE_AREA_NAVIGATION = [
  { label: "Overview", slug: DATABASE_AREA_SLUG, icon: LiveLayoutGrid },
  { label: "Databases", slug: "databases", icon: LiveDatabase },
  { label: "Storage", slug: "storage", icon: LiveCloud },
  { label: "Realtime", slug: "realtime", icon: LiveZap },
] as const;

export function isDatabaseAreaSection(slug: string): boolean {
  return DATABASE_AREA_NAVIGATION.some((item) => item.slug === slug);
}

/** The line above each page's title: the product, then what it's showing. */
export function databaseAreaEyebrow(scope: string): string {
  return `${DATABASE_AREA_NAME} · ${scope === "~" ? "All projects" : scope}`;
}
