/** Realtime in the browser: one connection, as many channels as you need. */

export interface Pass {
  url: string;
  token: string;
  expiresAt?: string;
}

export interface Member<Presence = unknown> {
  /** One connection. The same person can have several open. */
  id: string;
  user: string | null;
  presence: Presence | null;
}

export interface Message<Data = unknown> {
  event: string;
  data: Data;
  /** Null when your own server sent it. */
  from: { id: string; user: string | null } | null;
}

export type Status = "connecting" | "connected" | "closed";

export interface ConnectOptions {
  /**
   * An address on your site that answers with a pass, or a function that
   * gets one. Asked again for every new connection.
   */
  pass: string | (() => Promise<Pass>);
  onStatus?: (status: Status) => void;
}

export interface Channel {
  /** Hear one event, or every one with `"*"`. Returns how to stop. */
  on<Data = unknown>(event: string, listener: (message: Message<Data>) => void): () => void;
  /** Send to everyone else in the channel. Settles once it's on its way. */
  send(event: string, data?: unknown): Promise<void>;
  /** Share something about yourself here, such as a name or a cursor. */
  setPresence(presence: unknown): Promise<void>;
  /** Hear who is here, now and at every change. Returns how to stop. */
  onMembers<Presence = unknown>(listener: (members: Member<Presence>[]) => void): () => void;
  /** Hear why the channel couldn't be joined. Returns how to stop. */
  onError(listener: (error: Error) => void): () => void;
  leave(): void;
}

export interface Connection {
  channel(name: string): Channel;
  close(): void;
}

type Incoming =
  | { type: "ready"; id: string }
  | { type: "joined"; channel: string; members: Member[]; ref?: number }
  | { type: "done"; ref?: number }
  | { type: "error"; message: string; ref?: number }
  | { type: "member"; channel: string; member: Member }
  | { type: "left"; channel: string; id: string }
  | ({ type: "message"; channel: string } & Message);

interface Waiting {
  resolve(): void;
  reject(error: Error): void;
}

interface Room {
  presence: unknown;
  members: Map<string, Member>;
  listeners: Map<string, Set<(message: Message) => void>>;
  memberListeners: Set<(members: Member[]) => void>;
  errorListeners: Set<(error: Error) => void>;
}

const PROTOCOL = "multivrs-realtime";
/** A closed lid or a lost network says nothing, so ask now and then. */
const PING_MS = 25_000;
const LONGEST_WAIT_MS = 30_000;

/** Connect, and stay connected: lost connections come back by themselves. */
export function connect({ onStatus, pass }: ConnectOptions): Connection {
  const rooms = new Map<string, Room>();
  const waiting = new Map<number, Waiting>();
  let socket: WebSocket | null = null;
  let status: Status | null = null;
  let closed = false;
  let failures = 0;
  let refs = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let answered = true;

  function setStatus(next: Status) {
    if (status === next) return;
    status = next;
    onStatus?.(next);
  }

  async function open() {
    if (closed) return;
    setStatus("connecting");
    let current: Pass;
    try {
      current = typeof pass === "string" ? await fetchPass(pass) : await pass();
    } catch {
      return again();
    }
    if (closed) return;
    const mine = new WebSocket(current.url, [PROTOCOL, current.token]);
    socket = mine;
    mine.onopen = () => {
      failures = 0;
      answered = true;
      setStatus("connected");
      for (const [name, room] of rooms) join(name, room);
      ping = setInterval(() => {
        // No answer since the last one: the connection is dead.
        if (!answered) return lost(mine);
        answered = false;
        mine.send("ping");
      }, PING_MS);
    };
    mine.onmessage = ({ data }) => {
      answered = true;
      if (data !== "pong") hear(JSON.parse(String(data)) as Incoming);
    };
    mine.onclose = () => lost(mine);
  }

  function lost(which: WebSocket) {
    if (socket !== which) return;
    socket = null;
    which.onclose = null;
    which.close();
    clearInterval(ping);
    for (const { reject } of waiting.values()) reject(new Error("The connection was lost"));
    waiting.clear();
    for (const room of rooms.values()) {
      room.members.clear();
      tellMembers(room);
    }
    again();
  }

  function again() {
    if (closed) return;
    setStatus("connecting");
    // Longer each time and never all at once, so a busy moment can pass.
    const wait = Math.min(LONGEST_WAIT_MS, 500 * 2 ** failures);
    failures += 1;
    retry = setTimeout(open, wait * (0.5 + Math.random() / 2));
  }

  function hear(message: Incoming) {
    if ("ref" in message && message.ref !== undefined) {
      const one = waiting.get(message.ref);
      waiting.delete(message.ref);
      if (message.type === "error") one?.reject(new Error(message.message));
      else one?.resolve();
    }
    if (!("channel" in message)) return;
    const room = rooms.get(message.channel);
    if (!room) return;
    if (message.type === "message") {
      const { data, event, from } = message;
      for (const name of [event, "*"]) {
        for (const listener of room.listeners.get(name) ?? []) listener({ data, event, from });
      }
      return;
    }
    if (message.type === "joined") {
      room.members = new Map(message.members.map((member) => [member.id, member]));
    } else if (message.type === "member") room.members.set(message.member.id, message.member);
    else room.members.delete(message.id);
    tellMembers(room);
  }

  /** Say something and wait for the answer to it. */
  function ask(body: Record<string, unknown>): Promise<void> {
    if (socket?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Not connected right now"));
    }
    refs += 1;
    const ref = refs;
    const answer = new Promise<void>((resolve, reject) => waiting.set(ref, { reject, resolve }));
    socket.send(JSON.stringify({ ...body, ref }));
    return answer;
  }

  function join(name: string, room: Room) {
    if (socket?.readyState !== WebSocket.OPEN) return;
    ask({ channel: name, presence: room.presence, type: "join" }).catch((error: Error) => {
      for (const listener of room.errorListeners) listener(error);
    });
  }

  function channel(name: string): Channel {
    let room = rooms.get(name);
    if (!room) {
      room = {
        errorListeners: new Set(),
        listeners: new Map(),
        memberListeners: new Set(),
        members: new Map(),
        presence: null,
      };
      rooms.set(name, room);
      join(name, room);
    }
    const it = room;
    return {
      on(event, listener) {
        const all = it.listeners.get(event) ?? new Set();
        it.listeners.set(event, all);
        return listen(all, listener as (message: Message) => void);
      },
      onError: (listener) => listen(it.errorListeners, listener),
      onMembers(listener) {
        const typed = listener as (members: Member[]) => void;
        typed([...it.members.values()]);
        return listen(it.memberListeners, typed);
      },
      send: (event, data) => ask({ channel: name, data: data ?? null, event, type: "send" }),
      async setPresence(presence) {
        // Kept for the next connection too.
        it.presence = presence;
        if (socket?.readyState === WebSocket.OPEN) {
          await ask({ channel: name, presence, type: "presence" });
        }
      },
      leave() {
        rooms.delete(name);
        if (socket?.readyState === WebSocket.OPEN) {
          ask({ channel: name, type: "leave" }).catch(() => {});
        }
      },
    };
  }

  void open();
  return {
    channel,
    close() {
      closed = true;
      clearTimeout(retry);
      clearInterval(ping);
      const last = socket;
      socket = null;
      last?.close();
      for (const { reject } of waiting.values()) reject(new Error("The connection was closed"));
      waiting.clear();
      setStatus("closed");
    },
  };
}

async function fetchPass(url: string): Promise<Pass> {
  const response = await fetch(url, { method: "POST" });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as Pass;
}

function tellMembers(room: Room) {
  const members = [...room.members.values()];
  for (const listener of room.memberListeners) listener(members);
}

function listen<Listener>(all: Set<Listener>, listener: Listener): () => void {
  all.add(listener);
  return () => all.delete(listener);
}
