// Multivrs for Svelte.
//
//   <!-- App.svelte, or your root +layout.svelte -->
//   <script>
//     import { provideMultivrs, SignedIn, SignedOut, SignInButton, UserButton } from "@multivrs/svelte";
//     provideMultivrs({ issuer: "https://acme.auth.multivrs.app", clientId: "app_…" });
//   </script>
//
//   <SignedOut><SignInButton /></SignedOut>
//   <SignedIn><UserButton /></SignedIn>
//
//   <!-- Anywhere below it -->
//   <script>
//     const auth = useAuth();
//   </script>
//   Hi {auth.user?.name}
//
// Leave out `issuer` and `clientId` when your server has the Multivrs sign-in
// routes, as @multivrs/sveltekit gives it.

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
export { useAccounts, useOrganizations } from "./accounts.svelte.js";
export { default as ActingBanner } from "./components/ActingBanner.svelte";
export { default as CreateOrganization } from "./components/CreateOrganization.svelte";
export { default as GoogleOneTap } from "./components/GoogleOneTap.svelte";
export { default as OrganizationProfile } from "./components/OrganizationProfile.svelte";
export { default as OrganizationSwitcher } from "./components/OrganizationSwitcher.svelte";
export { default as Protect } from "./components/Protect.svelte";
export { default as SignedIn } from "./components/SignedIn.svelte";
export { default as SignedOut } from "./components/SignedOut.svelte";
export { default as SignIn } from "./components/SignIn.svelte";
export { default as SignInButton } from "./components/SignInButton.svelte";
export { default as SignOutButton } from "./components/SignOutButton.svelte";
export { default as SignUp } from "./components/SignUp.svelte";
export { default as SignUpButton } from "./components/SignUpButton.svelte";
export { default as UserButton } from "./components/UserButton.svelte";
export { default as UserProfile } from "./components/UserProfile.svelte";
export { provideMultivrs, type UseAuth, useAuth, useMultivrs } from "./context";
