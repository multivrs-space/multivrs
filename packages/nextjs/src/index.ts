// Multivrs for Next.js, all from one name.
//
//   import { multivrsAuth } from "@multivrs/nextjs"; // lib/auth.ts
//   import { SignIn, UserButton, useUser } from "@multivrs/nextjs"; // components
//
// Server Components, route handlers, server actions and proxy.ts get this file.
// Client Components get client.ts, with no server code in it. In the Pages
// Router, a page is both, so its server parts are at "@multivrs/nextjs/server".
export * from "@multivrs/react";
export * from "./server";
