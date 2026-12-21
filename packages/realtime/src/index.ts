/** Realtime for your server. Never import this in the browser: it holds your key. */

export interface RealtimeOptions {
  /** Your project key. Read from MULTIVRS_PROJECT_KEY when left out. */
  projectKey?: string;
  /** Where Multivrs is. Only for testing. */
  apiUrl?: string;
}

export interface PassOptions {
  /** Who this is, shown to others in their channels. */
  user?: string | null;
  /** Channels they may listen to. `room:*` is every one starting `room:`. */
  listen?: string[];
  /** Channels they may also send to. */
  send?: string[];
  /** Seconds it works for: a minute to a day, an hour when left out. */
  expiresIn?: number;
}

/** A pass to some channels. Give it to the browser as it is. */
export interface Pass {
  url: string;
  token: string;
  expiresAt: string;
}

export interface OutgoingMessage {
  channel: string;
  event: string;
  data?: unknown;
}

export class RealtimeError extends Error {
  override name = "RealtimeError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface Realtime {
  /** Make a pass for one person. Check who they are first. */
  createPass(options: PassOptions): Promise<Pass>;
  /** Send to a channel. Returns how many connections got it. */
  send(channel: string, event: string, data?: unknown): Promise<number>;
  /** Send up to 100 messages at once. */
  sendMany(messages: OutgoingMessage[]): Promise<number>;
}

/** Use a pass again until it has this long left. */
const EARLY_MS = 60_000;

export function createRealtime(options: RealtimeOptions = {}): Realtime {
  const apiUrl = (
    options.apiUrl ??
    process.env.MULTIVRS_API_URL ??
    "https://multivrs.space"
  ).replace(/\/+$/, "");
  let own: Promise<Pass> | null = null;

  async function createPass(pass: PassOptions): Promise<Pass> {
    const projectKey = options.projectKey ?? process.env.MULTIVRS_PROJECT_KEY;
    if (!projectKey) throw new RealtimeError("Set MULTIVRS_PROJECT_KEY to your project key", 401);
    const response = await fetch(`${apiUrl}/api/v1/realtime/token`, {
      body: JSON.stringify(pass),
      headers: { authorization: `Bearer ${projectKey}`, "content-type": "application/json" },
      method: "POST",
    });
    return answer<Pass>(response);
  }

  /** This server's own pass, shared by everything it sends. */
  async function ownPass(): Promise<Pass> {
    const current = await own?.catch(() => null);
    if (current && Date.parse(current.expiresAt) - EARLY_MS > Date.now()) return current;
    own = createPass({ send: ["*"] });
    return own;
  }

  async function sendMany(messages: OutgoingMessage[]): Promise<number> {
    const { token, url } = await ownPass();
    const response = await fetch(`${url.replace(/^ws/, "http")}/publish`, {
      body: JSON.stringify({ messages }),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      method: "POST",
    });
    return (await answer<{ delivered: number }>(response)).delivered;
  }

  return {
    createPass,
    sendMany,
    send: (channel, event, data) => sendMany([{ channel, event, data }]),
  };
}

/** A refusal, with what was wrong in the request first. */
interface ErrorBody {
  message?: string;
  details?: { message?: string }[];
}

async function answer<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as
    | (T & { error?: string | ErrorBody })
    | null;
  if (response.ok && body) return body;
  const error = body?.error;
  const message =
    typeof error === "string" ? error : (error?.details?.[0]?.message ?? error?.message);
  throw new RealtimeError(message ?? `Realtime answered ${response.status}`, response.status);
}
