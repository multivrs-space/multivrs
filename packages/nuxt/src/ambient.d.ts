// What this uses of Nuxt and Nitro, which are the app's own.

declare module "nuxt/app" {
  import type { H3Event } from "h3";
  import type { App } from "vue";

  interface Going {
    path: string;
    fullPath: string;
  }
  export function defineNuxtPlugin(setup: (nuxt: { vueApp: App }) => void): object;
  export function useRequestEvent(): H3Event | undefined;
  export function useRuntimeConfig(): { public: Record<string, unknown> };
  export function useState<Value>(key: string, first: () => Value): { value: Value };
  export function abortNavigation(): false;
  export function addRouteMiddleware(
    name: string,
    middleware: (to: Going, from: Going) => unknown,
    options?: { global?: boolean },
  ): void;
}

declare module "nitropack/runtime" {
  import type { H3Event } from "h3";

  export function useRuntimeConfig(event?: H3Event): Record<string, unknown>;
}

interface ImportMeta {
  /** True while Nuxt makes pages ahead of time. */
  readonly prerender?: boolean;
}
