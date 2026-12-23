// Live messages and presence from Astro: createRealtime() for your server, and
// connect() for channels in the browser, in a <script>.
export * from "@multivrs/realtime";
export {
  type Channel,
  type Connection,
  type ConnectOptions,
  connect,
  type Member,
  type Message,
  type Pass,
  type Status,
} from "@multivrs/realtime/client";
