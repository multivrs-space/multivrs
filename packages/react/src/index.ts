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
//   <MultivrsProvider issuer="https://acme.auth.multivrs.space" clientId="app_…">
//
//   const { isSignedIn, userId, getToken } = useAuth();
//   const { user } = useUser();
//   <SignedOut><SignInButton /></SignedOut>
//   <SignIn /> // the sign-in form itself, on a page of yours
//   <UserProfile /> // their account, on a page of yours
//   <UserButton /> // their picture, with a menu: manage account, sign out

export {
  Protect,
  SignedIn,
  SignedOut,
  SignInButton,
  SignOutButton,
  SignUpButton,
} from "./components";
export { GoogleOneTap } from "./google-one-tap";
export { type UseAccounts, type UseAuth, useAccounts, useAuth, useUser } from "./hooks";
export { MultivrsProvider, type MultivrsProviderProps, useMultivrs } from "./provider";
export type {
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
