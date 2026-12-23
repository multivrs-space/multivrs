// The inside of a sandbox: a process that holds one database's functions and
// nothing else. It has no permissions at all, so it can't reach the network,
// files or variables of the machine it's on. It speaks to the service over
// its input and output, one JSON message a line, and the service does the
// rest: reading and changing the database, and requests to other places.
import { AsyncLocalStorage } from "node:async_hooks";
import { Worker as Thread } from "node:worker_threads";

// `Deno` itself stays, as the node:… modules need it; without permissions there's
// little it can do.
const { stdin, stdout, exit } = Deno;
const input = stdin.readable.getReader();
const output = stdout.writable.getWriter();
delete globalThis.Worker;
delete globalThis.WebSocket;
delete globalThis.WebSocketStream;
delete globalThis.EventSource;
delete globalThis.WebTransport;

// A thread would go on when its function is over, and has a memory of its own.
// Everybody gets this same class, whose constructor calls its parent's.
Object.setPrototypeOf(
  Thread,
  class {
    constructor() {
      throw new Error("Threads aren't available here.");
    }
  },
);
Object.freeze(Thread);

const encoder = new TextEncoder();
let sending = Promise.resolve();
function send(message) {
  const line = encoder.encode(`${JSON.stringify(message)}\n`);
  sending = sending.then(() => output.write(line)).catch(() => exit(0));
}

/** What the call that's running is: its id, and whether it may reach out. */
const running = new AsyncLocalStorage();
const calls = new Map();
const asked = new Map();
let last = 0;

class Refused extends Error {
  constructor({ code, data, message, status }) {
    super(message);
    this.name = "DataError";
    // Another function's word to the caller stays one.
    if (data !== undefined) {
      this.multivrs = "app";
      this.data = data;
    }
    this.code = code;
    this.status = status;
  }
}

/** Have the service do something for the running call. */
function ask(does, given) {
  const call = running.getStore();
  if (!call || call.over) {
    return Promise.reject(
      new Error("This was asked after its function had finished. Await everything you start."),
    );
  }
  last += 1;
  const op = last;
  return new Promise((resolve, reject) => {
    asked.set(op, { reject, resolve, call });
    call.asked.add(op);
    send({ type: "ask", call: call.id, op, does, given });
  });
}

const fromBase64 = (text) => Uint8Array.from(atob(text), (one) => one.charCodeAt(0));
function toBase64(bytes) {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

const onlyInActions = (what) => {
  const call = running.getStore();
  if (call?.kind === "action") return;
  throw new Error(
    call
      ? `${what} only works in an action: a ${call.kind} can be run again at any time.`
      : `${what} only works inside an action, not while your files load.`,
  );
};

globalThis.fetch = async (where, options) => {
  onlyInActions("fetch");
  const request = new Request(where, options);
  request.signal.throwIfAborted();
  const body = request.body ? toBase64(new Uint8Array(await request.arrayBuffer())) : null;
  const asking = ask("fetch", {
    body,
    headers: [...request.headers],
    method: request.method,
    redirect: request.redirect,
    url: request.url,
  });
  const aborted = new Promise((_, reject) => {
    request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
  });
  const answer = await Promise.race([asking, aborted]);
  const { stream } = answer;
  const empty = [101, 204, 205, 304].includes(answer.status) || request.method === "HEAD";
  const read = running.getStore();
  const chunks = new ReadableStream({
    async pull(controller) {
      const { chunk } = await running.run(read, () => ask("fetch_read", { stream }));
      if (chunk === null) controller.close();
      else controller.enqueue(fromBase64(chunk));
    },
    cancel: () =>
      running.run(read, () => ask("fetch_close", { stream })).then(
        () => undefined,
        () => undefined,
      ),
  });
  const response = new Response(empty ? null : chunks, {
    headers: answer.headers,
    status: answer.status,
    statusText: answer.statusText,
  });
  Object.defineProperties(response, {
    redirected: { value: answer.redirected },
    url: { value: answer.url },
  });
  return response;
};

for (const name of ["setTimeout", "setInterval"]) {
  const real = globalThis[name];
  globalThis[name] = (...given) => {
    onlyInActions(name);
    return real(...given);
  };
}

const show = (value) => {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};
for (const level of ["debug", "log", "info", "warn", "error"]) {
  console[level] = (...given) => {
    const call = running.getStore();
    if (!call || call.lines >= 256) return;
    call.lines += 1;
    send({ type: "log", call: call.id, level, text: given.map(show).join(" ").slice(0, 32768) });
  };
}

/** Our own frames say nothing to whoever wrote the function. */
const problem = (error) => ({
  data: error?.multivrs === "app" ? (error.data ?? null) : undefined,
  code: typeof error?.code === "string" ? error.code : undefined,
  message: String(error?.message ?? error),
  stack: String(error?.stack ?? ""),
});

let functions;

async function load({ code }) {
  try {
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    const loaded = await import(url);
    functions = loaded.default;
    send({ type: "loaded", manifest: functions.manifest() });
  } catch (error) {
    send({ type: "failed", error: problem(error) });
  }
}

async function run({ id, kind, name, args, auth, variables, request }) {
  const call = { asked: new Set(), id, kind, lines: 0, over: false };
  calls.set(id, call);
  try {
    const value = await running.run(call, () =>
      functions.run({ args, ask, auth, kind, name, request, variables }),
    );
    call.over = true;
    // A write nobody waited for might not have happened yet.
    if (call.asked.size && kind !== "action") {
      throw new Error("Something was still under way when the function returned. Await it.");
    }
    send({ type: "done", id, value: value ?? null });
  } catch (error) {
    call.over = true;
    send({ type: "threw", id, error: problem(error) });
  } finally {
    calls.delete(id);
    for (const op of call.asked) asked.delete(op);
  }
}

function hear(message) {
  if (message.type === "load") void load(message);
  else if (message.type === "run") void run(message);
  else if (message.type === "stop") {
    const call = calls.get(message.id);
    if (!call) return;
    call.over = true;
    calls.delete(message.id);
    for (const op of call.asked) asked.delete(op);
  } else if (message.type === "ping") send({ type: "pong" });
  else if (message.type === "answer") {
    const waiting = asked.get(message.op);
    if (!waiting) return;
    asked.delete(message.op);
    waiting.call.asked.delete(message.op);
    if (message.error) waiting.reject(new Refused(message.error));
    else waiting.resolve(message.value);
  }
}

// A promise nobody waits for mustn't end everybody else's functions.
globalThis.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  running.getStore() && console.error("Not awaited:", event.reason);
});

const decoder = new TextDecoder();
let rest = "";
for (;;) {
  const { done, value } = await input.read();
  if (done) exit(0);
  const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
  rest = lines.pop();
  for (const line of lines) if (line) hear(JSON.parse(line));
}
