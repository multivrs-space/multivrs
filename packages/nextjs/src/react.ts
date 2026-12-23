// React in your Next.js app: the signed-in user, sign-in buttons, your database,
// uploads and realtime, in client components. It talks to the sign-in routes
// your server already has, so tokens stay in HttpOnly cookies.
//
//   // app/layout.tsx
//   import { MultivrsProvider } from "@multivrs/nextjs/react";
//   import { auth } from "@/lib/auth";
//   import { initialSession } from "@multivrs/nextjs";
//   <MultivrsProvider initialSession={initialSession(await auth())}>{children}</MultivrsProvider>
//
//   const { user } = useUser();
//   <SignedOut><SignInButton /></SignedOut>
//
// The database's hooks are at @multivrs/nextjs/data/client. Those for uploads and
// realtime are at @multivrs/react/storage and /realtime, which this installs.

export * from "@multivrs/react";
