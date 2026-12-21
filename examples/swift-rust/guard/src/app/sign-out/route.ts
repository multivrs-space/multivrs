import type { RouteHandler } from "swift-rust/router";

export const POST: RouteHandler = () =>
  new Response(null, {
    status: 303,
    headers: { location: "/", "set-cookie": "session=; Path=/; Max-Age=0" },
  });
