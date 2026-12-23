import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cacheTag } from "next/cache";
import { stegaClean } from "next-sanity";
import type {
  DocCategory,
  DocContent,
  DocItem,
  DocSubItem,
} from "@/features/docs/types";
import { type DynamicFetchOptions, sanityFetch } from "./live";
import { docPageBySlugQuery, docsNavigationQuery } from "./queries";

export const DOCS_NAVIGATION_TAG = "sanity:docs-navigation";
export const DOCS_PAGE_TAG = "sanity:docs-page";

interface RawNavChild {
  _id: string;
  title: string;
  slug: string;
  badge?: string;
  order?: number;
  icon?: string;
  summary?: string;
  sdks?: string[] | null;
}

interface RawNavItem {
  _id: string;
  title: string;
  slug: string;
  badge?: string;
  order?: number;
  icon?: string;
  section?: string;
  summary?: string;
  sdks?: string[] | null;
  children?: RawNavChild[];
}

interface RawNavCategory {
  _id: string;
  title: string;
  slug: string;
  icon?: string;
  order?: number;
  section?: string;
  description?: string;
  items?: RawNavItem[];
}

/** A page's SDK list, with draft-preview markers removed; none means every SDK. */
function sdkList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.map((sdk) => stegaClean(String(sdk)));
}

/**
 * Pages being written, to read on your own machine before they go to Sanity:
 * the documents as Sanity holds them. Never used in production.
 */
function localDocs(): any[] | null {
  if (process.env.NODE_ENV !== "development") return null;
  const file = join(process.cwd(), "../../outputs/docs/site.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

function localNavigation(documents: any[]): RawNavCategory[] {
  const inOrder = (a: any, b: any) => (a.order ?? 99) - (b.order ?? 99);
  const flat = (one: any) => ({ ...one, slug: one.slug?.current });
  const pages = documents.filter((one) => one._type === "docPage");
  return documents
    .filter((one) => one._type === "docCategory")
    .map((category) => ({
      ...flat(category),
      items: pages
        .filter((one) => one.category?._ref === category._id && !one.parent)
        .sort(inOrder)
        .map((item) => ({
          ...flat(item),
          children: pages
            .filter((one) => one.parent?._ref === item._id)
            .sort(inOrder)
            .map(flat),
        })),
    }));
}

function localPage(documents: any[], slug: string): any {
  const page = documents.find(
    (one) => one._type === "docPage" && one.slug?.current === slug,
  );
  if (!page) return null;
  const linked = (to?: { _ref: string }) =>
    documents.find((one) => one._id === to?._ref);
  return {
    ...page,
    slug,
    category: linked(page.category),
    parent: linked(page.parent),
    perSdk: page.body?.some(
      (one: any) =>
        ["sdkCode", "sdkSection"].includes(one._type) ||
        one.items?.some((item: any) => item.showFor?.length > 0),
    ),
  };
}

export async function getDocsNavigation(
  options: DynamicFetchOptions = { perspective: "published", stega: false },
): Promise<DocCategory[]> {
  const local = localDocs();
  return local
    ? toNavigation(localNavigation(local))
    : fetchNavigation(options);
}

async function fetchNavigation(
  options: DynamicFetchOptions,
): Promise<DocCategory[]> {
  "use cache";
  cacheTag(DOCS_NAVIGATION_TAG);

  try {
    const { data } = await sanityFetch({
      query: docsNavigationQuery,
      perspective: options.perspective,
      stega: options.stega,
    });
    return Array.isArray(data) ? toNavigation(data as RawNavCategory[]) : [];
  } catch (error) {
    console.warn("Failed to fetch docs navigation from Sanity Live:", error);
    return [];
  }
}

function toNavigation(data: RawNavCategory[]): DocCategory[] {
  const categories: DocCategory[] = data.map((cat) => {
    const items: DocItem[] = (cat.items || []).map((item) => {
      const children: DocSubItem[] = (item.children || []).map((child) => ({
        id: child._id,
        title: child.title,
        slug: child.slug,
        href: `/docs/${child.slug}`,
        summary: child.summary,
        badge: child.badge as any,
        sdks: sdkList(child.sdks),
      }));

      const hasChildren = children.length > 0;
      return {
        id: item._id,
        title: item.title,
        slug: item.slug,
        href: item.slug ? `/docs/${item.slug}` : "/docs",
        summary: item.summary,
        icon: item.icon,
        badge: item.badge as any,
        order: item.order ?? 99,
        // Draft previews mark strings for visual editing; compare clean values.
        section:
          stegaClean(item.section) === "reference" ||
          stegaClean(cat.section) === "reference"
            ? "reference"
            : "guides",
        sdks: sdkList(item.sdks),
        hasChevron: hasChildren,
        children: hasChildren ? children : undefined,
      };
    });

    return {
      id: cat._id,
      title: cat.title,
      slug: cat.slug,
      icon: cat.icon,
      order: cat.order ?? 99,
      items,
    };
  });

  return categories.sort((a, b) => a.order - b.order);
}

export async function getDocPageBySlug(
  slug: string,
  options: DynamicFetchOptions = { perspective: "published", stega: false },
): Promise<DocContent | null> {
  const wanted = slug.replace(/^\/+|\/+$/g, "");
  const local = localDocs();
  return local
    ? toPage(localPage(local, wanted), wanted)
    : fetchPage(wanted, options);
}

async function fetchPage(
  slug: string,
  options: DynamicFetchOptions,
): Promise<DocContent | null> {
  "use cache";
  cacheTag(DOCS_PAGE_TAG);

  try {
    const { data } = await sanityFetch({
      query: docPageBySlugQuery,
      params: { slug },
      perspective: options.perspective,
      stega: options.stega,
    });
    return toPage(data, slug);
  } catch (error) {
    console.warn("Failed to fetch doc page from Sanity Live:", error);
    return null;
  }
}

function toPage(sanityDoc: any, slug: string): DocContent | null {
  if (!sanityDoc) return null;
  const categoryTitle = sanityDoc.parent?.title
    ? `${sanityDoc.category?.title ?? ""} › ${sanityDoc.parent.title}`
    : sanityDoc.category?.title;

  return {
    _id: sanityDoc._id,
    title: sanityDoc.title,
    slug: sanityDoc.slug ?? slug,
    summary: sanityDoc.summary,
    badge: sanityDoc.badge,
    icon: sanityDoc.icon,
    categoryTitle,
    categorySlug: sanityDoc.category?.slug,
    body: sanityDoc.body,
    perSdk: sanityDoc.perSdk === true,
  };
}
