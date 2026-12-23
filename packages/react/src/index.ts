"use client";

// Multivrs for React.
//
//   // An app with a server (swift-rust, Next.js, Express, Hono, Bun) that has
//   // the Multivrs sign-in routes at /api/auth:
//   <MultivrsProvider>
//     <App />
//   </MultivrsProvider>
//
//   // A browser-only app (Vite and the like):
//   <MultivrsProvider issuer="https://acme.auth.multivrs.app" clientId="app_…">
//
//   const { isSignedIn, userId, getToken } = useAuth();
//   const { user } = useUser();
//   <SignedOut><SignInButton /></SignedOut>
//   <SignIn /> // the sign-in form itself, on a page of yours
//   <UserProfile /> // their account, on a page of yours
//   <OrganizationSwitcher /> // the team they're working in, and their others
//   <OrganizationProfile /> // that team: its people, roles and invitations
//   <UserButton /> // their picture, with a menu: manage account, sign out

export { ActingBanner, type ActingBannerProps } from "./acting-banner";
export type {
  Appearance,
  AppearanceColor,
  AppearancePage,
  AppearancePart,
  AppearanceScreen,
  AppearanceTheme,
  ScreenAppearance,
} from "./appearance";
export {
  Protect,
  SignedIn,
  SignedOut,
  SignInButton,
  SignOutButton,
  SignUpButton,
} from "./components";
export {
  CreateOrganization,
  type CreateOrganizationProps,
} from "./create-organization";
export { GoogleOneTap } from "./google-one-tap";
export { type UseAccounts, type UseAuth, useAccounts, useAuth, useUser } from "./hooks";
export {
  OrganizationProfile,
  type OrganizationProfileProps,
} from "./organization-profile";
export {
  OrganizationSwitcher,
  type OrganizationSwitcherProps,
} from "./organization-switcher";
export {
  type MyOrganization,
  type OrganizationSuggestion,
  type UseOrganizations,
  useOrganizations,
} from "./organizations";
export { MultivrsProvider, type MultivrsProviderProps, useMultivrs } from "./provider";
export type {
  ActiveOrganization,
  InitialSession,
  OtherAccount,
  Profile,
  SessionState,
  SignInOptions,
  SignOutOptions,
  TokenOptions,
} from "./session";
export { SignIn, type SignInProps, SignUp, type SignUpProps } from "./sign-in";
export { UserButton, type UserButtonProps } from "./user-button";
export { UserProfile, type UserProfileProps } from "./user-profile";
export type { Words } from "./words";
