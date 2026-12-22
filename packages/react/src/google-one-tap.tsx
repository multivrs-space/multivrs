"use client";

import { useEffect, useRef } from "react";
import { useMultivrs, useSessionState } from "./provider";
import { landing } from "./sign-in";

interface GoogleId {
  initialize(options: Record<string, unknown>): void;
  prompt(): void;
  cancel(): void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleId } };
  }
}

const SCRIPT = "https://accounts.google.com/gsi/client";
let loading: Promise<GoogleId> | null = null;

function google(): Promise<GoogleId> {
  loading ??= new Promise((resolve, reject) => {
    const failed = () => {
      loading = null;
      reject(new Error("Google's sign-in script didn't load."));
    };
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => {
      const id = window.google?.accounts?.id;
      if (id) resolve(id);
      else failed();
    };
    script.onerror = failed;
    document.head.append(script);
  });
  return loading;
}

/**
 * Google's own prompt, in the corner of any page: one click for people signed
 * in to Google. Turn it on beside Google in your Auth app first. It loads
 * Google's script, and shows nothing to people who are already signed in.
 */
export function GoogleOneTap({
  redirectTo,
}: {
  /** Where to land afterwards. Default: they stay on the page. */
  redirectTo?: string;
}) {
  const { source } = useMultivrs();
  const { isLoaded, isSignedIn, isGuest } = useSessionState();
  const wanted = isLoaded && (!isSignedIn || isGuest);
  const to = useRef(redirectTo);
  to.current = redirectTo;
  useEffect(() => {
    if (!wanted) return;
    let shown: GoogleId | null = null;
    let gone = false;
    const signIn = async (credential: string) => {
      const result = await source.form.step("google", { credential });
      // A second step, the terms or a waitlist: the form knows what to do.
      if (result.status !== "signed_in") await source.signIn({ returnTo: to.current });
      else if (to.current) window.location.assign(landing(to.current, ""));
    };
    const show = async () => {
      const { oneTapClientId } = await source.form.options();
      if (!oneTapClientId || gone) return;
      const id = await google();
      if (gone) return;
      id.initialize({
        client_id: oneTapClientId,
        callback: ({ credential }: { credential: string }) =>
          void signIn(credential).catch(() => source.signIn({ returnTo: to.current })),
        use_fedcm_for_prompt: true,
      });
      id.prompt();
      shown = id;
    };
    // Blocked, or offline. The page's own sign-in button is still there.
    void show().catch(() => undefined);
    return () => {
      gone = true;
      shown?.cancel();
    };
  }, [source, wanted]);
  return null;
}
