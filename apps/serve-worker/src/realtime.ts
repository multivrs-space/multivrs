import { REALTIME_PROTOCOL } from "./realtime-hub";
import { MAX_MESSAGE, publishSchema } from "./realtime-messages";
import { allows, verifyRealtimeToken } from "./realtime-token";
import type { Env } from "./types";

const PATH = "/_multivrs/realtime";
const PUBLISH_PATH = `${PATH}/publish`;

/**
 * Realtime, on any of our addresses: browsers connect to the path itself,
 * and a project's server posts to `/publish`. Both show a signed pass.
 */
export async function handleRealtime(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname !== PATH && pathname !== PUBLISH_PATH) return null;
  if (!env.REALTIME || !env.REALTIME_SECRET) {
    return new Response("Realtime is unavailable", { status: 503 });
  }
  return pathname === PATH
    ? connect(request, env.REALTIME, env.REALTIME_SECRET)
    : publish(request, env.REALTIME, env.REALTIME_SECRET);
}

async function connect(
  request: Request,
  hubs: NonNullable<Env["REALTIME"]>,
  secret: string,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Connect with a WebSocket", {
      headers: { upgrade: "websocket" },
      status: 426,
    });
  }
  // A browser can't set headers here. An address would end up in logs, so
  // the pass comes as the second of the protocols it offers.
  const [protocol, token = ""] = (request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((part) => part.trim());
  const claims = protocol === REALTIME_PROTOCOL ? await verifyRealtimeToken(token, secret) : null;
  if (!claims) return new Response("That pass isn't valid", { status: 401 });
  const headers = new Headers({
    upgrade: "websocket",
    "x-realtime-claims": JSON.stringify(claims).replace(
      /[^\x20-\x7e]/g,
      (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ),
  });
  return hubs.getByName(claims.project).fetch("https://realtime/", { headers });
}

async function publish(
  request: Request,
  hubs: NonNullable<Env["REALTIME"]>,
  secret: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { headers: { allow: "POST" }, status: 405 });
  }
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const claims = await verifyRealtimeToken(token, secret);
  if (!claims) return Response.json({ error: "That pass isn't valid" }, { status: 401 });
  const text = await request.text();
  if (text.length > MAX_MESSAGE) {
    return Response.json({ error: "That's too much for one request" }, { status: 413 });
  }
  const parsed = publishSchema.safeParse(safeJson(text));
  if (!parsed.success) {
    const error = parsed.error.issues[0]?.message ?? "Not messages we know";
    return Response.json({ error }, { status: 422 });
  }
  const refused = parsed.data.messages.find(({ channel }) => !allows(claims.send, channel));
  if (refused) {
    return Response.json({ error: `You may not send to ${refused.channel}` }, { status: 403 });
  }
  const delivered = await hubs
    .getByName(claims.project)
    .publish(claims.project, parsed.data.messages);
  return Response.json({ delivered });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
