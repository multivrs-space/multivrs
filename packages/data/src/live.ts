import { DataError, type DataOptions } from "./shared";

/** Rows that stay up to date until you stop. */
export interface Live<Row, All = Row[]> {
  stop(): void;
  /**
   * Show a change at once, while it's being saved. It goes away when the
   * saved rows arrive, or if saving fails.
   *
   *     rows.preview(notes.create(note), (now) => [...now, note]);
   */
  preview<Saved>(saving: Promise<Saved>, change: (rows: All) => All): Promise<Saved>;
}

export interface Watchable<Row, All = Row[]> {
  /**
   * Get the rows now and again each time they change, whoever changes them.
   * An error means they stopped for good, except when your own function threw
   * it: that one runs again when what it read changes. A lost connection comes
   * back alone.
   */
  live(onRows: (rows: All) => void, onError?: (error: DataError) => void): Live<Row, All>;
  /** The same for two queries that ask the same. */
  readonly key: string;
}

/** A query that can be asked for its first so many. */
export interface Listable<Row> extends Watchable<Row> {
  limit(rows: number): Watchable<Row>;
}

/** The most rows one question gives. */
const MOST = 1_000;

/**
 * The first pages of a list as one question, and whether there's more. It
 * asks for the whole list so far, so nothing is missed or shown twice when
 * rows come and go.
 */
export function firstPages<Row>(query: Listable<Row>, size: number, pages: number) {
  const shown = Math.min(size * pages, MOST);
  return {
    // One more than is shown says whether there's another page.
    query: query.limit(Math.min(shown + 1, MOST)),
    split: (rows: Row[]) => ({ hasMore: rows.length > shown, rows: rows.slice(0, shown) }),
  };
}

export type Question =
  | { table: string; query: string }
  | { collection: string; query: string }
  | { function: string; args: Record<string, unknown> };

interface Preview {
  change: (answer: unknown) => unknown;
  saved: boolean;
  /** Rows have come in since it began. */
  heard: boolean;
}

interface Watcher {
  question: Question;
  /** The rows, or whatever else a function gave. */
  answer: { is: unknown } | null;
  previews: Set<Preview>;
  show(): void;
  fail(error: DataError): void;
}

type Said =
  | { type: "ready" | "token" | "pong" }
  | { type: "rows"; id: number; rows: unknown[] }
  /** A number is a row we have already, by its place. */
  | { type: "change"; id: number; rows: unknown[] }
  /** Something a function returned that isn't a list of objects. */
  | { type: "value"; id: number; value: unknown }
  /** A function's error, which a later change may put right. */
  | { type: "problem"; id: number; error: Refusal }
  | { type: "error"; id?: number; error: Refusal };

interface Refusal {
  code: string;
  message: string;
  data?: unknown;
}

const PING_MS = 25_000;
const SILENCE_MS = 60_000;
const MOST_WAIT_MS = 30_000;
/** How long a saved change stays previewed if no rows come in. */
const PREVIEW_MS = 3_000;
/** Refusals that time puts right. */
const PASSING = new Set(["unavailable", "too_many_requests", "internal"]);
const STATUS: Record<string, number> = {
  bad_request: 400,
  forbidden: 403,
  not_found: 404,
  unauthorized: 401,
};

const refusal = ({ code, data, message }: Refusal) =>
  new DataError(message, STATUS[code] ?? (data === undefined ? 500 : 400), code, data);

/** One connection for everything being watched, open while anything is. */
export class LiveConnection {
  #options: DataOptions;
  #watchers = new Map<number, Watcher>();
  #last = 0;
  #socket: WebSocket | null = null;
  #ready = false;
  #tries = 0;
  #heard = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #ping: ReturnType<typeof setInterval> | undefined;

  constructor(options: DataOptions) {
    this.#options = options;
  }

  watchable<Row, All = Row[]>(question: Question): Watchable<Row, All> {
    return {
      key: JSON.stringify([this.#options.url, this.#options.key, question]),
      live: (onRows, onError) => this.#watch(question, onRows, onError),
    };
  }

  signInChanged() {
    if (this.#ready) void this.#sendToken(this.#socket);
  }

  #watch<Row, All>(
    question: Question,
    onRows: (rows: All) => void,
    onError?: (error: DataError) => void,
  ): Live<Row, All> {
    this.#last += 1;
    const id = this.#last;
    const watcher: Watcher = {
      question,
      answer: null,
      previews: new Set(),
      show() {
        if (!this.answer) return;
        let { is } = this.answer;
        for (const { change } of this.previews) is = change(is);
        onRows(is as All);
      },
      fail: (error) => onError?.(error),
    };
    this.#watchers.set(id, watcher);
    if (this.#ready) this.#send({ type: "watch", id, ...question });
    else this.#connect();

    const end = (preview: Preview) => {
      if (watcher.previews.delete(preview) && this.#watchers.has(id)) watcher.show();
    };
    return {
      stop: () => {
        if (!this.#watchers.delete(id)) return;
        if (this.#ready) this.#send({ type: "stop", id });
        // Another often starts right away, as when a page changes.
        setTimeout(() => this.#watchers.size === 0 && this.#close(), 1_000);
      },
      preview: async (saving, change) => {
        const preview: Preview = {
          change: change as Preview["change"],
          heard: false,
          saved: false,
        };
        watcher.previews.add(preview);
        watcher.show();
        try {
          const saved = await saving;
          preview.saved = true;
          if (preview.heard) end(preview);
          else setTimeout(() => end(preview), PREVIEW_MS);
          return saved;
        } catch (error) {
          end(preview);
          throw error;
        }
      },
    };
  }

  #connect() {
    if (this.#socket || this.#retry) return;
    const url = `${this.#options.url.replace(/^http/, "ws").replace(/\/+$/, "")}/live`;
    const socket = new WebSocket(url);
    this.#socket = socket;
    this.#heard = Date.now();
    this.#ping = setInterval(() => {
      if (Date.now() - this.#heard > SILENCE_MS) this.#lost(socket);
      else if (this.#ready) this.#send({ type: "ping" });
    }, PING_MS);
    socket.onopen = async () => {
      try {
        const token = (await this.#options.token?.()) ?? null;
        if (this.#socket === socket) this.#send({ type: "hello", key: this.#options.key, token });
      } catch {
        this.#lost(socket);
      }
    };
    socket.onmessage = ({ data }) => {
      if (this.#socket === socket) this.#hear(socket, JSON.parse(String(data)) as Said);
    };
    socket.onclose = () => this.#lost(socket);
    socket.onerror = () => this.#lost(socket);
  }

  #send(message: object) {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  async #sendToken(socket: WebSocket | null) {
    try {
      const token = (await this.#options.token?.()) ?? null;
      if (socket && this.#socket === socket) this.#send({ type: "token", token });
    } catch {
      // Asked again when the connection is made anew.
      if (socket) this.#lost(socket);
    }
  }

  #hear(socket: WebSocket, said: Said) {
    this.#heard = Date.now();
    switch (said.type) {
      case "ready":
        this.#ready = true;
        this.#tries = 0;
        for (const [id, { question }] of this.#watchers)
          this.#send({ type: "watch", id, ...question });
        return;
      case "token":
        void this.#sendToken(socket);
        return;
      case "rows":
      case "value":
      case "change": {
        const watcher = this.#watchers.get(said.id);
        if (!watcher) return;
        const before = (watcher.answer?.is ?? []) as unknown[];
        watcher.answer = {
          is:
            said.type === "value"
              ? said.value
              : said.type === "rows"
                ? said.rows
                : said.rows.map((row) => (typeof row === "number" ? before[row] : row)),
        };
        for (const preview of watcher.previews) {
          preview.heard = true;
          if (preview.saved) watcher.previews.delete(preview);
        }
        watcher.show();
        return;
      }
      case "problem": {
        const watcher = this.#watchers.get(said.id);
        if (watcher) watcher.answer = null;
        watcher?.fail(refusal(said.error));
        return;
      }
      case "error": {
        const { code } = said.error;
        if (said.id === undefined && PASSING.has(code)) return this.#lost(socket);
        const error = refusal(said.error);
        const ids = said.id === undefined ? [...this.#watchers.keys()] : [said.id];
        const failed = ids.flatMap((id) => this.#watchers.get(id) ?? []);
        for (const id of ids) this.#watchers.delete(id);
        if (!this.#watchers.size) this.#close();
        for (const watcher of failed) watcher.fail(error);
      }
    }
  }

  #lost(socket: WebSocket) {
    if (this.#socket !== socket) return;
    this.#close();
    if (!this.#watchers.size) return;
    // Spread out, so everyone doesn't come back in the same moment.
    const wait = Math.min(MOST_WAIT_MS, 500 * 2 ** this.#tries) * (0.5 + Math.random() / 2);
    this.#tries += 1;
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      if (this.#watchers.size) this.#connect();
    }, wait);
  }

  #close() {
    const socket = this.#socket;
    this.#socket = null;
    this.#ready = false;
    clearInterval(this.#ping);
    clearTimeout(this.#retry);
    this.#retry = undefined;
    socket?.close();
  }
}
