// React in your swift-rust app: the signed-in user, sign-in buttons, your database,
// uploads and realtime, in client components. It talks to the sign-in routes
// your server already has, so tokens stay in HttpOnly cookies.
//
//   // A "use client" component, rendered from your layout:
//   import { MultivrsProvider } from "@multivrs/swift-rust/react";
//   <MultivrsProvider initialSession={session}>{children}</MultivrsProvider>
//
//   // and in the layout itself: initialSession(await auth()) from @multivrs/swift-rust
//
//   const { user } = useUser();
//   <SignedOut><SignInButton /></SignedOut>
//
// The database's hooks are at @multivrs/swift-rust/data/client. Those for uploads and
// realtime are at @multivrs/react/storage and /realtime, which this installs.

export * from "@multivrs/react";
