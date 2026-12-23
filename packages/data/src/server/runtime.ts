/**
 * Runs your functions where they're deployed. The command line puts this in
 * front of your files; the service calls it from inside a sandbox.
 */
import { MultivrsMail, type SendEmailOptions } from "@multivrs/mail";
import { createRealtime } from "@multivrs/realtime";
import { createStorage } from "@multivrs/storage";
import { createDatabase } from "../database";
import { type FunctionRef, type Kind, nameOf } from "../references";
import type { Answer, Call } from "../shared";
import { AppError, type Defined, type Every } from "./define";
import { describeSchema, type SchemaDefinition } from "./schema";
import { checkFields, fieldsSchema } from "./values";

/** Has the service do something for the function that's running. */
type Ask = (does: string, given: unknown) => Promise<any>;

interface Run {
  name: string;
  kind: Kind;
  args: unknown;
  auth: Record<string, unknown> | null;
  variables: Record<string, string>;
  ask: Ask;
  /** For an address of yours, in place of `args`. */
  request?: { url: string; method: string; headers: [string, string][]; body: string | null };
}

type Module = Record<string, unknown>;

const isFunction = (value: unknown): value is Defined =>
  typeof value === "object" && (value as Defined | null)?.multivrs === "function";

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
};

function everySeconds(every: Every): { seconds: number } | { cron: string } {
  if ("cron" in every) return every;
  const seconds =
    "seconds" in every
      ? every.seconds
      : "minutes" in every
        ? every.minutes * 60
        : every.hours * 3600;
  return { seconds };
}

/** JSON has no undefined, dates or big numbers: say so rather than lose them. */
function plain(value: unknown, at: string): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new Error(`${at} gave a ${typeof value}, which can't be sent. Turn it into text first.`);
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error(`${at} gave ${value}, which can't be sent.`);
  }
  return value;
}

/** Our other products, with the keys that are kept as variables. */
function products(variables: Record<string, string>) {
  const apiUrl = variables.MULTIVRS_API_URL;
  // An empty key would be looked for elsewhere; ours says how to set it.
  const key = (name: string) => {
    const found = variables[name];
    if (found) return found;
    throw new Error(`Set it first: multivrs-db env set ${name} <your key>`);
  };
  return {
    get storage() {
      return createStorage({ apiUrl, projectKey: key("MULTIVRS_PROJECT_KEY") });
    },
    get realtime() {
      return createRealtime({ apiUrl, projectKey: key("MULTIVRS_PROJECT_KEY") });
    },
    get mail() {
      const { emails } = new MultivrsMail({ apiKey: key("MULTIVRS_API_KEY"), baseUrl: apiUrl });
      return {
        // Thrown, so a function that's tried again is when an email isn't sent.
        send: async (message: SendEmailOptions) => {
          const { data, error } = await emails.send(message);
          if (error) throw error;
          return data;
        },
      };
    },
  };
}

export function start(
  modules: Record<string, Module>,
  { schema }: { schema?: SchemaDefinition } = {},
) {
  const functions = new Map<string, Defined>();
  for (const [path, module] of Object.entries(modules)) {
    for (const [name, one] of Object.entries(module)) {
      if (isFunction(one)) functions.set(`${path.replaceAll("/", ".")}.${name}`, one);
    }
  }

  function known(ref: FunctionRef, kinds: Kind[]): string {
    const name = nameOf(ref);
    const found = functions.get(name);
    if (!found) throw new Error(`There's no function called ${name}`);
    if (!kinds.includes(found.kind)) {
      throw new Error(`${name} is ${found.kind === "action" ? "an" : "a"} ${found.kind}`);
    }
    return name;
  }

  function context({ ask, auth, kind, variables }: Run) {
    const call: Call = async (method, path, steps, body) =>
      (await ask("db", {
        method,
        path,
        query: `${new URLSearchParams(steps)}`,
        body: body ?? null,
      })) as Answer;
    const run =
      (kinds: Kind[]) =>
      (ref: FunctionRef, args: unknown = {}) =>
        ask("run", { name: known(ref, kinds), args });
    const schedule = (when: number, ref: FunctionRef, args: unknown = {}) => {
      if (!Number.isFinite(when)) throw new Error("Say when with a date or a number");
      return ask("schedule", { name: known(ref, ["mutation", "action"]), args, at: when });
    };
    const userId = typeof auth?.sub === "string" ? auth.sub : null;
    const context = {
      auth: {
        claims: auth,
        userId,
        require() {
          if (userId) return userId;
          throw Object.assign(new AppError("Sign in first."), { code: "unauthorized" });
        },
      },
      env: variables,
      runQuery: run(["query"]),
      ...(kind === "query"
        ? {}
        : {
            runMutation: run(["mutation"]),
            scheduler: {
              after: (ms: number, ref: FunctionRef, args?: unknown) =>
                schedule(Date.now() + Math.max(0, ms), ref, args),
              at: (when: Date | number, ref: FunctionRef, args?: unknown) =>
                schedule(Number(when), ref, args),
              cancel: (id: string) => ask("cancel", { id }),
            },
          }),
      ...(kind === "action" ? { runAction: run(["action"]) } : {}),
      db: {
        // Watching is for pages; a query is watched as a whole.
        ...createDatabase(call, { watchable: () => ({}) as never }),
        sql: (text: TemplateStringsArray, ...values: unknown[]) =>
          ask("sql", {
            text: [...text],
            values: values.map((one) => plain(one, "A value")),
          }),
      },
    };
    if (kind !== "action") return context;
    // Copied as they are: reading one is what asks for its key.
    return Object.defineProperties(context, Object.getOwnPropertyDescriptors(products(variables)));
  }

  const routes = [...functions.values()].flatMap(({ handler, starts }) =>
    starts?.by === "request" ? [{ ...starts, handler }] : [],
  );

  async function answerRequest(run: Run) {
    const given = run.request;
    if (!given) return null;
    const { pathname } = new URL(given.url);
    const fits = (path: string) =>
      path.endsWith("/*") ? pathname.startsWith(path.slice(0, -1)) : pathname === path;
    const route = routes
      .filter((one) => one.method === given.method && fits(one.path))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!route) return null;
    const request = new Request(given.url, {
      body:
        given.body === null ? undefined : Uint8Array.from(atob(given.body), (c) => c.charCodeAt(0)),
      headers: given.headers,
      method: given.method,
    });
    const response = (await route.handler(context(run), request)) as Response;
    return {
      body: toBase64(new Uint8Array(await response.arrayBuffer())),
      headers: [...response.headers],
      status: response.status,
    };
  }

  return {
    manifest: () => ({
      version: 1,
      functions: [...functions].map(([name, one]) => ({
        args: fieldsSchema(one.args),
        kind: one.kind,
        name,
        public: one.visibility === "public",
        retries: one.retries ?? 0,
        starts: one.starts?.by ?? null,
      })),
      routes: routes.map(({ method, path }) => ({ method, path })),
      crons: [...functions].flatMap(([name, { starts }]) =>
        starts?.by === "clock"
          ? [{ args: {}, every: everySeconds(starts.every), name, run: name }]
          : [],
      ),
      changes: [...functions].flatMap(([run, { starts }]) =>
        starts?.by === "change"
          ? [{ name: starts.name, of: starts.of, run, when: starts.when }]
          : [],
      ),
      collections: describeSchema(schema ?? {}),
    }),
    async run(run: Run): Promise<unknown> {
      if (run.request) return answerRequest(run);
      const one = functions.get(run.name);
      if (!one) throw new Error(`There's no function called ${run.name}`);
      const args = (run.args ?? {}) as Record<string, unknown>;
      if (one.starts) return plain(await one.handler(context(run), args), run.name);
      try {
        checkFields(one.args, args, "");
      } catch (error) {
        // Whoever called has to hear what was wrong with it.
        throw Object.assign(new AppError((error as Error).message), { code: "bad_request" });
      }
      const result = plain(await one.handler(context(run), args), run.name);
      one.returns?.check(result, `What ${run.name} returned`);
      return result;
    },
  };
}
