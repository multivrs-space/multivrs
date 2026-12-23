// What "@multivrs/tanstack-start" is in the browser: the components and hooks, with none of
// the server's code. Your bundler picks this or index.ts by itself.
import { createMiddleware } from "@tanstack/react-start";

export { AuthError, allows } from "@multivrs/auth";
export * from "@multivrs/react";

/**
 * `src/start.ts` is part of the browser's bundle as well. There's nothing for
 * it to do there, so none of the server's code comes along.
 */
export const multivrsAuth = () => ({ middleware: createMiddleware() });
