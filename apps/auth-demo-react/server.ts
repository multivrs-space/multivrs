// A browser-only React app: this server only hands out the page. Sign-in
// happens in the browser, straight with Multivrs Auth.
import index from "./index.html";

const server = Bun.serve({
  port: Number(process.env.PORT ?? 5173),
  // Every path is the app, so Auth can send people back to any of them.
  routes: { "/*": index },
  development: process.env.NODE_ENV !== "production",
});

process.stdout.write(`React demo on ${server.url}\n`);
