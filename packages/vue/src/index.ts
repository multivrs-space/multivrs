// Multivrs for Vue.
//
//   // main.ts
//   import { createMultivrs } from "@multivrs/vue";
//   createApp(App)
//     .use(createMultivrs({ issuer: "https://acme.auth.multivrs.app", clientId: "app_…" }))
//     .mount("#app");
//
//   // In a component:
//   const { isSignedIn, userId, getToken } = useAuth();
//   const { user } = useUser();
//
//   <SignedOut><SignInButton /></SignedOut>
//   <SignedIn><UserButton /></SignedIn>
//   <SignIn /> <!-- the sign-in form itself, on a page of yours -->
//
// Leave out `issuer` and `clientId` when your server has the Multivrs sign-in
// routes, as @multivrs/nuxt does.

export type {
  ActiveOrganization,
  Appearance,
  AppearanceColor,
  AppearancePage,
  AppearancePart,
  AppearanceTheme,
  FlowResult,
  InitialSession,
  Multivrs,
  MultivrsOptions,
  MyInvitation,
  MyOrganization,
  Needs,
  OrganizationSuggestion,
  Organizations,
  OtherAccount,
  Profile,
  ScreenAppearance,
  SessionState,
  SignInOptions,
  SignOutOptions,
  TokenOptions,
} from "@multivrs/js";
export * from "./components";
export { type UseAuth, useAccounts, useAuth, useOrganizations, useUser } from "./composables";
export { createMultivrs, type MultivrsPlugin, useMultivrs, useSession } from "./plugin";
