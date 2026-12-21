import type { RouteHandler } from "swift-rust/router";

// Saves the language someone picked, so the proxy uses it next time.
// A posted form arrives in `body` as its URL-encoded text.
export const POST: RouteHandler = ({ body }) => {
  const lang =
    new URLSearchParams(typeof body === "string" ? body : "").get("lang") === "fr" ? "fr" : "en";
  return new Response(null, {
    status: 303,
    headers: {
      location: `/${lang}`,
      "set-cookie": `lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`,
    },
  });
};
