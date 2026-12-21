// Runs before every page: keeps sign-ins fresh and guards /dashboard.
// Pages that read the signed-in user start with 'use bun', so they render
// for each request instead of once at build time.
export { proxy as default } from "@/lib/auth";
