"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { DEFAULT_DOCS_SDK, docsSdk, docsSdkPath, splitDocsSdk } from "../sdks";

const STORAGE_KEY = "multivrs:docs-sdk";
const CHANGE_EVENT = "multivrs:docs-sdk-change";
/** Where the choice lives when the browser won't let us save it. */
let unsaved: string | null = null;

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  // Another tab picked an SDK.
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function read() {
  let saved = unsaved;
  try {
    saved = window.localStorage.getItem(STORAGE_KEY) ?? unsaved;
  } catch {
    // Storage is blocked; use the choice made on this page.
  }
  return docsSdk(saved) ? (saved as string) : DEFAULT_DOCS_SDK;
}

function save(id: string) {
  unsaved = id;
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage is blocked: the choice lasts until the page is reloaded.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** The SDK the reader last picked, whatever page they are on. */
function useSavedSdk() {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_DOCS_SDK);
}

/**
 * The SDK the docs are shown in: the one in the address when there is one,
 * else the reader's last choice. Picking another on a page written for each
 * SDK moves to that SDK's version of it.
 */
export function useDocsSdk() {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const saved = useSavedSdk();
  const { sdk: urlSdk } = splitDocsSdk(pathname);
  const setSdk = useCallback(
    (id: string, { navigate = true }: { navigate?: boolean } = {}) => {
      if (!docsSdk(id)) return;
      save(id);
      if (navigate && urlSdk && id !== urlSdk) {
        router.push(docsSdkPath(pathname, id) + window.location.hash);
      }
    },
    [pathname, router, urlSdk],
  );
  return [urlSdk ?? saved, setSdk] as const;
}

/** Slugs of the pages that have a version for each SDK. */
const PerSdkPages = createContext<ReadonlySet<string>>(new Set());

export function DocsSdkProvider({
  perSdkSlugs,
  children,
}: {
  perSdkSlugs: string[];
  children: React.ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const saved = useSavedSdk();
  const { sdk: urlSdk } = splitDocsSdk(pathname);
  // An address with an SDK in it is a choice too, e.g. a shared link.
  useEffect(() => {
    if (urlSdk && urlSdk !== saved) save(urlSdk);
  }, [urlSdk, saved]);
  const slugs = useMemo(() => new Set(perSdkSlugs), [perSdkSlugs]);
  return <PerSdkPages.Provider value={slugs}>{children}</PerSdkPages.Provider>;
}

/**
 * Turns a docs link into the reader's SDK's version when the page has one;
 * other links are returned as they are.
 */
export function useDocsHref() {
  const perSdk = useContext(PerSdkPages);
  const [sdk] = useDocsSdk();
  return useCallback(
    (href: string, forSdk?: string) => {
      const [, path = "", rest = ""] = href.match(/^([^?#]*)(.*)$/) ?? [];
      const plain = splitDocsSdk(path).path.replace(/\/+$/, "");
      const slug = plain.replace(/^\/docs\/?/, "");
      if (!plain.startsWith("/docs") || !perSdk.has(slug)) return href;
      return docsSdkPath(plain, forSdk ?? sdk) + rest;
    },
    [perSdk, sdk],
  );
}

/**
 * On the plain address of a page written for each SDK (an old link, say),
 * moves to the reader's SDK's version.
 */
export function DocsSdkRedirect() {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  useEffect(() => {
    if (splitDocsSdk(pathname).sdk) return;
    // Read the saved choice here: on the first render the hook would still
    // give the server's default.
    router.replace(
      docsSdkPath(pathname, read()) +
        window.location.search +
        window.location.hash,
    );
  }, [pathname, router]);
  return null;
}
