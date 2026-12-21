import { DurableObject } from "cloudflare:workers";
import {
  clientMessageSchema,
  MAX_MESSAGE,
  type Member,
  type ServerMessage,
} from "./realtime-messages";
import { allows, type RealtimeClaims } from "./realtime-token";
import type { Env } from "./types";
import { recordUsage } from "./usage";

/** Close codes the client library acts on. */
export const CLOSE_EXPIRED = 4001;
const MAX_CHANNELS = 20;
/** Messages one connection may send in a second. */
const MAX_PER_SECOND = 50;

/** Kept with each connection, so it survives the hub going to sleep. */
interface Connection {
  id: string;
  project: string;
  user: string | null;
  listen: string[];
  send: string[];
  expires: number;
  /** Channels joined, with what the person shares about themselves there. */
  channels: Record<string, unknown>;
}

/**
 * All of one project's open connections. It sleeps while nothing is said,
 * with every connection still open, and wakes for the next message.
 */
export class RealtimeHub extends DurableObject<Env> {
  /** Only a brake, so losing it when the hub sleeps is fine. */
  private recent = new Map<string, { second: number; count: number }>();

  constructor(context: DurableObjectState, env: Env) {
    super(context, env);
    // Answered without waking the hub.
    context.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** Open a connection for someone whose pass was already checked. */
  async fetch(request: Request): Promise<Response> {
    const claims = JSON.parse(request.headers.get("x-realtime-claims") ?? "") as RealtimeClaims;
    if (this.ctx.getWebSockets().length >= claims.connections) {
      return new Response("Too many connections are open for this project", { status: 429 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const connection: Connection = {
      id: crypto.randomUUID(),
      project: claims.project,
      user: claims.user,
      listen: claims.listen,
      send: claims.send,
      expires: claims.expires,
      channels: {},
    };
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(connection);
    say(server, { type: "ready", id: connection.id });
    return new Response(null, {
      headers: { "sec-websocket-protocol": REALTIME_PROTOCOL },
      status: 101,
      webSocket: client,
    });
  }

  /** Messages from the project's own server. Returns how many got each. */
  publish(project: string, messages: { channel: string; event: string; data?: unknown }[]): number {
    let delivered = 0;
    for (const { channel, data, event } of messages) {
      delivered += this.tell(channel, {
        type: "message",
        channel,
        event,
        data: data ?? null,
        from: null,
      });
    }
    recordUsage(this.env, project, "realtime_messages", messages.length + delivered);
    return delivered;
  }

  async webSocketMessage(socket: WebSocket, raw: ArrayBuffer | string): Promise<void> {
    const me = connectionOf(socket);
    if (!me) return;
    if (me.expires * 1000 <= Date.now()) {
      this.expire(socket);
      return;
    }
    let ref: number | undefined;
    try {
      if (typeof raw !== "string" || raw.length > MAX_MESSAGE) {
        throw new Error(`Messages can be ${MAX_MESSAGE} characters of text`);
      }
      const json: unknown = JSON.parse(raw);
      ref = refOf(json);
      if (this.tooFast(me.id)) throw new Error("Too many messages. Slow down.");
      const parsed = clientMessageSchema.safeParse(json);
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message ?? "Not a message we know");
      }
      this.act(socket, me, parsed.data);
    } catch (error) {
      const message = error instanceof Error ? error.message : "That didn't work";
      say(socket, { type: "error", message, ref });
    }
  }

  webSocketClose(socket: WebSocket): void {
    this.gone(socket);
  }

  webSocketError(socket: WebSocket): void {
    this.gone(socket);
  }

  private act(
    socket: WebSocket,
    me: Connection,
    message: ReturnType<typeof clientMessageSchema.parse>,
  ): void {
    const { channel, ref } = message;
    const joined = Object.hasOwn(me.channels, channel);
    switch (message.type) {
      case "join": {
        if (!allows(me.listen, channel)) throw new Error(`You may not listen to ${channel}`);
        if (!joined && Object.keys(me.channels).length >= MAX_CHANNELS) {
          throw new Error(`One connection can join ${MAX_CHANNELS} channels`);
        }
        me.channels[channel] = message.presence ?? null;
        keep(socket, me);
        const members = this.members(channel);
        say(socket, { type: "joined", channel, members, ref });
        this.announce(socket, me, channel);
        return;
      }
      case "presence": {
        if (!joined) throw new Error(`Join ${channel} first`);
        me.channels[channel] = message.presence ?? null;
        keep(socket, me);
        this.announce(socket, me, channel);
        say(socket, { type: "done", ref });
        return;
      }
      case "leave": {
        delete me.channels[channel];
        keep(socket, me);
        if (joined) this.leave(me, channel, socket);
        say(socket, { type: "done", ref });
        return;
      }
      case "send": {
        if (!allows(me.send, channel)) throw new Error(`You may not send to ${channel}`);
        const delivered = this.tell(
          channel,
          {
            type: "message",
            channel,
            event: message.event,
            data: message.data ?? null,
            from: { id: me.id, user: me.user },
          },
          socket,
        );
        recordUsage(this.env, me.project, "realtime_messages", 1 + delivered);
        say(socket, { type: "done", ref });
        return;
      }
    }
  }

  private announce(socket: WebSocket, me: Connection, channel: string): void {
    const member = { id: me.id, user: me.user, presence: me.channels[channel] };
    const told = this.tell(channel, { type: "member", channel, member }, socket);
    if (told) recordUsage(this.env, me.project, "realtime_messages", told);
  }

  private leave(me: Connection, channel: string, socket: WebSocket): void {
    const told = this.tell(channel, { type: "left", channel, id: me.id }, socket);
    if (told) recordUsage(this.env, me.project, "realtime_messages", told);
  }

  private members(channel: string): Member[] {
    return this.ctx.getWebSockets().flatMap((socket) => {
      const it = connectionOf(socket);
      return it && Object.hasOwn(it.channels, channel)
        ? [{ id: it.id, user: it.user, presence: it.channels[channel] }]
        : [];
    });
  }

  /** Say something to everyone in a channel but `except`. */
  private tell(channel: string, message: ServerMessage, except?: WebSocket): number {
    const text = JSON.stringify(message);
    const now = Date.now();
    let told = 0;
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === except) continue;
      const it = connectionOf(socket);
      if (!it || !Object.hasOwn(it.channels, channel)) continue;
      if (it.expires * 1000 <= now) {
        this.expire(socket);
        continue;
      }
      try {
        socket.send(text);
        told += 1;
      } catch {
        // It's closing; its own close event says so to the others.
      }
    }
    return told;
  }

  private tooFast(id: string): boolean {
    const second = Math.floor(Date.now() / 1000);
    const last = this.recent.get(id);
    const count = last?.second === second ? last.count + 1 : 1;
    this.recent.set(id, { second, count });
    return count > MAX_PER_SECOND;
  }

  private expire(socket: WebSocket): void {
    socket.close(CLOSE_EXPIRED, "The pass ran out");
    this.gone(socket);
  }

  private gone(socket: WebSocket): void {
    const me = connectionOf(socket);
    if (!me) return;
    // Once only: closing can be reported after we closed it ourselves.
    socket.serializeAttachment(null);
    this.recent.delete(me.id);
    for (const channel of Object.keys(me.channels)) this.leave(me, channel, socket);
  }
}

export const REALTIME_PROTOCOL = "multivrs-realtime";

function connectionOf(socket: WebSocket): Connection | null {
  return socket.deserializeAttachment() as Connection | null;
}

function keep(socket: WebSocket, connection: Connection): void {
  try {
    socket.serializeAttachment(connection);
  } catch {
    throw new Error("That's too much to share on one connection");
  }
}

function say(socket: WebSocket, message: ServerMessage): void {
  try {
    socket.send(JSON.stringify(message));
  } catch {
    // It closed while we were answering.
  }
}

function refOf(json: unknown): number | undefined {
  const ref = (json as { ref?: unknown } | null)?.ref;
  return typeof ref === "number" ? ref : undefined;
}
