import type { RouteHandler } from "swift-rust/router";

// A posted form arrives in `body` as its URL-encoded text.
export const POST: RouteHandler = ({ body }) => {
  const form = new URLSearchParams(typeof body === "string" ? body : "");
  const as = form.get("as") === "admin" ? "admin" : "member";
  const next = String(form.get("next") ?? "");
  // Only go back to a page on this site: "//other.example" leaves it.
  const local = next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\");
  return new Response(null, {
    status: 303,
    headers: {
      location: local ? next : "/account",
      "set-cookie": `session=${as}; Path=/; HttpOnly; SameSite=Lax`,
    },
  });
};
