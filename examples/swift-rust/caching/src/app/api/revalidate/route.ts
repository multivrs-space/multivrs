import { revalidateTag } from "swift-rust/cache";
import type { RouteHandler } from "swift-rust/router";

// Drops everything cached under the "rates" tag, then goes back to the page.
// In a real app, protect this route, for example with a secret header.
export const POST: RouteHandler = () => {
  revalidateTag("rates");
  return new Response(null, { status: 303, headers: { location: "/" } });
};
