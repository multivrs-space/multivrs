"use client";

import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_DOCS_SDK, docsSdk } from "../sdks";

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

/** The SDK the reader picked, shared by the switcher and every code block. */
export function useDocsSdk() {
  const sdk = useSyncExternalStore(subscribe, read, () => DEFAULT_DOCS_SDK);
  const setSdk = useCallback((id: string) => {
    if (!docsSdk(id)) return;
    unsaved = id;
    try {
      window.localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // Storage is blocked: the choice lasts until the page is reloaded.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);
  return [sdk, setSdk] as const;
}
