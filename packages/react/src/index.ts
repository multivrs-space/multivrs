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
//   <SignedIn><SignOutButton /></SignedIn>

export { SignedIn, SignedOut, SignInButton, SignOutButton, SignUpButton } from "./components";
export { type UseAuth, useAuth, useUser } from "./hooks";
export { MultivrsProvider, type MultivrsProviderProps, useMultivrs } from "./provider";
export type {
  InitialSession,
  Profile,
  SessionState,
  SignInOptions,
  SignOutOptions,
} from "./session";
