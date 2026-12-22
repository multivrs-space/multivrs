export type DocsBadge =
  | "Flagship"
  | "New"
  | "Beta"
  | "Coming soon"
  | "Popular"
  | "Soon";

export type DocsSection = "guides" | "reference";

export interface DocSubItem {
  id: string;
  title: string;
  slug: string;
  href: string;
  summary?: string;
  badge?: DocsBadge;
  /** Listed in the sidebar only for these SDKs; every SDK when missing. */
  sdks?: string[];
}

export interface DocItem {
  id: string;
  title: string;
  slug: string;
  href: string;
  summary?: string;
  icon?: string;
  prefix?: string;
  badge?: DocsBadge;
  hasChevron?: boolean;
  order: number;
  /** Which sidebar tab the page sits under. */
  section: DocsSection;
  /** Listed in the sidebar only for these SDKs; every SDK when missing. */
  sdks?: string[];
  children?: DocSubItem[];
}

export interface DocCategory {
  id: string;
  title: string;
  slug: string;
  icon?: string;
  order: number;
  items: DocItem[];
}

export interface DocContent {
  _id?: string;
  title: string;
  slug: string;
  summary?: string;
  categoryTitle?: string;
  categorySlug?: string;
  badge?: DocsBadge;
  icon?: string;
  readTime?: string;
  body?: any[];
  /** Its code or sections change with the SDK. */
  perSdk: boolean;
  headings?: Array<{ id: string; text: string; level: number }>;
}
