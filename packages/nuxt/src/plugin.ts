// The module's plugin: who is signed in, for every component, from the first
// render on. The module adds it; there's nothing to import.

import type { InitialSession, MultivrsOptions } from "@multivrs/vue";
import { createMultivrs } from "@multivrs/vue";
import {
  abortNavigation,
  addRouteMiddleware,
  defineNuxtPlugin,
  useRequestEvent,
  useRuntimeConfig,
  useState,
} from "nuxt/app";
import type { OnEvent } from "./server";

export default defineNuxtPlugin((nuxt) => {
  const {
    protect = [],
    signInUrl,
    signUpUrl,
    ...options
  } = useRuntimeConfig().public.multivrs as MultivrsOptions & {
    protect?: string[];
  };
  const initial = useState<InitialSession | null | undefined>("multivrs", () => {
    const on = useRequestEvent()?.context.multivrs as OnEvent | undefined;
    if (!on) return undefined;
    if (!on.auth) return null;
    // Only the ids go to the browser, never the token.
    const { claims, sessionId, userId } = on.auth;
    return {
      actor: claims.act?.sub ?? null,
      isGuest: claims.guest === true,
      organization: claims.org ?? null,
      sessionId,
      userId,
    };
  });
  const multivrs = createMultivrs({ ...options, initialSession: initial.value });
  nuxt.vueApp.use(multivrs);

  // The server guards a page that's opened; this one, moving to it without a reload.
  if (typeof window === "undefined" || !protect.length) return;
  addRouteMiddleware(
    "multivrs",
    async (to) => {
      const guarded = protect.some(
        (path) => to.path === path || to.path.startsWith(`${path.replace(/\/+$/, "")}/`),
      );
      // Signing in never needs signing in, however wide `protect` is.
      const signingIn = to.path === signInUrl || to.path === signUpUrl;
      if (!guarded || signingIn || (await multivrs.ready()).isSignedIn) return;
      await multivrs.signIn({ returnTo: to.fullPath });
      return abortNavigation();
    },
    { global: true },
  );
});
