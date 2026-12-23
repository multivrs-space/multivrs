// The module's server middleware: the sign-in routes, fresh tokens and
// protected paths. The module adds it; there's nothing to import.

import { createWebAuth, type WebAuth } from "@multivrs/auth/web";
import { appendResponseHeader, defineEventHandler, sendRedirect, toWebRequest } from "h3";
import { useRuntimeConfig } from "nitropack/runtime";
import type { OnEvent, ServerOptions } from "./server";

let web: WebAuth | undefined;

export default defineEventHandler(async (event) => {
  // A page made while building is the same for everyone.
  if (import.meta.prerender) return;
  web ??= createWebAuth(useRuntimeConfig(event).multivrs as ServerOptions);
  const request = toWebRequest(event);
  const { pathname, search } = new URL(request.url);
  if (web.isAuthPath(pathname)) return web.handle(request);

  // Only the headers: the body is for whoever answers.
  const { cookies, state } = await web.session(
    new Request(request.url, { headers: event.headers }),
  );
  // A refreshed token, or a session that ended elsewhere.
  for (const cookie of cookies) appendResponseHeader(event, "set-cookie", cookie);
  if (!state && web.isProtected(pathname)) {
    return sendRedirect(event, web.signInUrl(request, `${pathname}${search}`), 307);
  }
  event.context.multivrs = { auth: state, web } satisfies OnEvent;
});
