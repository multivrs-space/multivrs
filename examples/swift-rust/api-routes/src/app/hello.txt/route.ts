import type { RouteHandler } from "swift-rust/router";

// Route handlers can answer with any content type, not only JSON.
export const GET: RouteHandler = () =>
  new Response("Hello from a route handler.\n", { headers: { "content-type": "text/plain" } });
