/**
 * The languages and frameworks the docs can show code for. Picking one in the
 * sidebar switches every page's code to it; pages fall back to their general
 * version when they have nothing for that SDK.
 */
export type DocsSdkGroup = "popular" | "official" | "any";

export interface DocsSdk {
  id: string;
  name: string;
  group: DocsSdkGroup;
  /** Logo in /public/icons, and the one for dark mode when it differs. */
  icon?: string;
  iconDark?: string;
}

export const DOCS_SDK_GROUPS: Record<DocsSdkGroup, string> = {
  popular: "Most popular",
  official: "Official SDKs",
  any: "Any language",
};

export const DOCS_SDKS: DocsSdk[] = [
  // Multivrs's own framework comes first and is the default.
  {
    id: "swift-rust",
    name: "swift-rust",
    group: "popular",
    icon: "/icons/swift-rust.svg",
  },
  {
    id: "nextjs",
    name: "Next.js",
    group: "popular",
    icon: "/icons/nextjs_icon_dark.svg",
  },
  { id: "react", name: "React", group: "popular", icon: "/icons/react.svg" },
  {
    id: "nodejs",
    name: "Node.js",
    group: "popular",
    icon: "/icons/nodejs.svg",
  },
  { id: "python", name: "Python", group: "popular", icon: "/icons/python.svg" },
  {
    id: "go",
    name: "Go",
    group: "popular",
    icon: "/icons/golang.svg",
    iconDark: "/icons/golang_dark.svg",
  },
  { id: "bun", name: "Bun", group: "official", icon: "/icons/bun.svg" },
  {
    id: "express",
    name: "Express",
    group: "official",
    icon: "/icons/expressjs.svg",
    iconDark: "/icons/expressjs_dark.svg",
  },
  { id: "hono", name: "Hono", group: "official", icon: "/icons/hono.svg" },
  { id: "react-router", name: "React Router", group: "official" },
  { id: "tanstack-start", name: "TanStack Start", group: "official" },
  { id: "vue", name: "Vue", group: "official" },
  { id: "nuxt", name: "Nuxt", group: "official" },
  { id: "svelte", name: "Svelte", group: "official" },
  { id: "sveltekit", name: "SvelteKit", group: "official" },
  { id: "angular", name: "Angular", group: "official" },
  { id: "astro", name: "Astro", group: "official" },
  { id: "fastify", name: "Fastify", group: "official" },
  { id: "elysia", name: "Elysia", group: "official" },
  {
    id: "javascript",
    name: "JavaScript",
    group: "official",
    icon: "/icons/javascript.svg",
  },
  { id: "ruby", name: "Ruby", group: "any", icon: "/icons/ruby.svg" },
  {
    id: "php",
    name: "PHP",
    group: "any",
    icon: "/icons/php.svg",
    iconDark: "/icons/php_dark.svg",
  },
  { id: "laravel", name: "Laravel", group: "any", icon: "/icons/laravel.svg" },
  { id: "dotnet", name: ".NET", group: "any", icon: "/icons/dotnet.svg" },
  { id: "java", name: "Java", group: "any", icon: "/icons/java.svg" },
  {
    id: "rust",
    name: "Rust",
    group: "any",
    icon: "/icons/rust.svg",
    iconDark: "/icons/rust_dark.svg",
  },
  { id: "elixir", name: "Elixir", group: "any", icon: "/icons/elixir.svg" },
];

export const DEFAULT_DOCS_SDK = "swift-rust";

export function docsSdk(id?: string | null): DocsSdk | undefined {
  return DOCS_SDKS.find((sdk) => sdk.id === id);
}

/**
 * Every page lives under /docs/<sdk>/..., like /docs/nextjs/auth/quickstart,
 * so an address always says which SDK it's for. A page slug must not start
 * with an SDK id followed by more segments, or its address would read as that
 * SDK's version of a page.
 */
export function splitDocsSdk(pathname: string): {
  sdk: string | null;
  path: string;
} {
  const [, id, rest] = pathname.match(/^\/docs\/([^/]+)(\/.+)$/) ?? [];
  if (id && rest && docsSdk(id)) {
    return { sdk: id, path: `/docs${rest}` };
  }
  return { sdk: null, path: pathname };
}

/** The address of a page's version for one SDK: /docs/x → /docs/<sdk>/x. */
export function docsSdkPath(path: string, sdk: string): string {
  const plain = splitDocsSdk(path).path;
  return plain.startsWith("/docs/")
    ? `/docs/${sdk}${plain.slice("/docs".length)}`
    : plain;
}
