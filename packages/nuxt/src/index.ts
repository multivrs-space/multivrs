// Multivrs for Nuxt.
//
//   // nuxt.config.ts
//   export default defineNuxtConfig({
//     modules: ["@multivrs/nuxt"],
//     multivrs: { protect: ["/dashboard"] },
//   });
//
//   <!-- In any component, with nothing to import -->
//   <SignedOut><SignInButton /></SignedOut>
//   <SignedIn><UserButton /></SignedIn>
//   const { userId } = useAuth();
//
//   // server/api/notes.ts
//   const session = getAuth(event); // { userId, sessionId, claims, token } or null
//
// It answers /api/auth/*, keeps sign-ins fresh, and guards the protected paths.
//
// Reads MULTIVRS_AUTH_ISSUER, MULTIVRS_AUTH_CLIENT_ID and MULTIVRS_AUTH_SECRET_KEY.
// Your database, files, realtime and email are at @multivrs/nuxt/data,
// /storage, /realtime and /mail.

import type { MultivrsOptions } from "@multivrs/vue";
import type { ServerOptions } from "./server";

export interface NuxtMultivrsOptions
  extends ServerOptions,
    Pick<MultivrsOptions, "appearance" | "data" | "language" | "localization"> {}

/** The parts of Nuxt this uses. */
interface Nuxt {
  hook(name: string, listener: (given: never) => void): void;
  options: {
    build: { transpile: unknown[] };
    multivrs?: NuxtMultivrsOptions;
    plugins: unknown[];
    runtimeConfig: { public: Record<string, unknown> } & Record<string, unknown>;
    serverHandlers: unknown[];
  };
}

const COMPONENTS = [
  "ActingBanner",
  "CreateOrganization",
  "GoogleOneTap",
  "OrganizationProfile",
  "OrganizationSwitcher",
  "Protect",
  "SignedIn",
  "SignedOut",
  "SignIn",
  "SignInButton",
  "SignOutButton",
  "SignUp",
  "SignUpButton",
  "UserButton",
  "UserProfile",
];
const COMPOSABLES = ["useAccounts", "useAuth", "useMultivrs", "useOrganizations", "useUser"];
const DATA = ["useAction", "useData", "useList", "useLive", "useMutation", "useQuery"];

/** Nuxt keeps an option nobody set as "", which would count as set. */
const onlySet = (options: object) =>
  Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));

function setup(given: NuxtMultivrsOptions | undefined, nuxt: Nuxt) {
  const { options } = nuxt;
  const { appearance, data, language, localization, ...server } = { ...options.multivrs, ...given };
  const { basePath, protect } = server;
  const signInUrl = server.signInUrl ?? process.env.MULTIVRS_AUTH_SIGN_IN_URL ?? "/sign-in";
  const signUpUrl = server.signUpUrl ?? process.env.MULTIVRS_AUTH_SIGN_UP_URL;
  options.runtimeConfig.multivrs = onlySet(server);
  // The browser gets only what it may know.
  options.runtimeConfig.public.multivrs = onlySet({
    appearance,
    basePath,
    data,
    language,
    localization,
    protect,
    signInUrl,
    signUpUrl,
  });
  options.build.transpile.push("@multivrs/nuxt", "@multivrs/vue");
  options.serverHandlers.unshift({ handler: "@multivrs/nuxt/middleware", middleware: true });
  options.plugins.unshift({ src: "@multivrs/nuxt/plugin" });

  nuxt.hook("components:extend", (components: object[]) => {
    for (const name of COMPONENTS) {
      const kebab = name.replace(/\B([A-Z])/g, "-$1").toLowerCase();
      components.push({
        chunkName: `components/multivrs-${kebab}`,
        export: name,
        filePath: "@multivrs/vue",
        global: false,
        kebabName: kebab,
        mode: "all",
        pascalName: name,
        prefetch: false,
        preload: false,
        shortPath: "@multivrs/vue",
      });
    }
  });
  nuxt.hook("imports:extend", (imports: object[]) => {
    for (const name of COMPOSABLES) imports.push({ from: "@multivrs/vue", name });
    for (const name of DATA) imports.push({ from: "@multivrs/vue/data", name });
  });
  nuxt.hook("nitro:config", (nitro: { imports?: false | { imports?: object[] } }) => {
    if (nitro.imports === false) return;
    nitro.imports ??= {};
    nitro.imports.imports ??= [];
    for (const name of ["currentUser", "getAuth", "getClient"]) {
      nitro.imports.imports.push({ from: "@multivrs/nuxt/server", name });
    }
  });
}

/** The Nuxt module: `modules: ["@multivrs/nuxt"]`, with its options under `multivrs`. */
const multivrs = Object.assign(setup, {
  getMeta: async () => ({
    compatibility: { nuxt: ">=4.0.0" },
    configKey: "multivrs",
    name: "@multivrs/nuxt",
  }),
});

export default multivrs;
