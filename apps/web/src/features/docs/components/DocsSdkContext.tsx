"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useSyncExternalStore } from "react";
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
 * else the reader's last choice. Picking another moves to that SDK's version
 * of the page.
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

/** An address with an SDK in it is a choice too, e.g. a shared link. */
export function useRememberDocsSdk() {
  const pathname = usePathname() ?? "";
  const saved = useSavedSdk();
  const { sdk: urlSdk } = splitDocsSdk(pathname);
  useEffect(() => {
    if (urlSdk && urlSdk !== saved) save(urlSdk);
  }, [urlSdk, saved]);
}

/** Puts the reader's SDK in a docs link; other links are left as they are. */
export function useDocsHref() {
  const [sdk] = useDocsSdk();
  return useCallback(
    (href: string, forSdk?: string) => {
      const [, path = "", rest = ""] = href.match(/^([^?#]*)(.*)$/) ?? [];
      const own = splitDocsSdk(path);
      const plain = own.path.replace(/\/+$/, "");
      if (!plain.startsWith("/docs/")) return href;
      // A link that names an SDK, such as from Go's page to React's, keeps it.
      return docsSdkPath(plain, forSdk ?? own.sdk ?? sdk) + rest;
    },
    [sdk],
  );
}

/** On a page's plain address (an old link, say), adds the reader's SDK. */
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
