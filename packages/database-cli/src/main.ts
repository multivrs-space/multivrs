#!/usr/bin/env node
/** multivrs-db: write functions for your database, try them and deploy them. */
import { existsSync, mkdirSync, watch, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { bundle, checkTypes, generate } from "./build";
import {
  ask,
  type Connection,
  connection,
  FOLDER,
  findProject,
  type Project,
  Said,
} from "./project";
import {
  exportRows,
  importRows,
  migrate,
  migrationStates,
  newMigration,
  writeTypes,
} from "./tables";

const HELP = `multivrs-db: functions that run next to your Multivrs Database

  init                      make a ${FOLDER}/ folder with an example in it
  dev                       deploy each time you save, and show what your functions log
  deploy                    check, build and deploy (--no-check skips TypeScript)
  codegen                   write ${FOLDER}/_generated without deploying

  migrate                   apply ${FOLDER}/migrations/*.sql that aren't yet (deploy does it too)
  migrate new <title>       start a new one
  migrate status            which are applied
  types                     write your tables' types to ${FOLDER}/_generated
  import <table> <file>     add rows from .csv, .json or .jsonl (--documents for a collection)
  export <table> <file>     save rows to .csv, .json or .jsonl (--documents for a collection)

  run <file.name> [json]    run a function (--as <user id> to be somebody)
  logs                      what your functions logged (--follow, --errors, --function <name>)
  jobs                      what's scheduled, running and finished

  env list                  your functions' variables
  env set <NAME> <value>
  env unset <NAME>

  deployments               what was deployed before
  rollback <id>             go back to one of those

It reads MULTIVRS_DATABASE_API_URL and MULTIVRS_DATABASE_SECRET_KEY from .env.local.`;

const say = (line = "") => process.stdout.write(`${line}\n`);
const paint = (code: number) => (text: string) =>
  process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text;
const [red, green, yellow, grey] = [31, 32, 33, 90].map(paint) as [
  ReturnType<typeof paint>,
  ReturnType<typeof paint>,
  ReturnType<typeof paint>,
  ReturnType<typeof paint>,
];

const time = (at: string | null) =>
  at ? new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "medium" }) : "";

interface Deployed {
  id: number;
  functions: number;
  crons: number;
  changes: number;
  routes: number;
  collections: string[];
}

const count = (many: number, one: string) => many && `${many} ${one}${many === 1 ? "" : "s"}`;

async function applyMigrations(project: Project, to: Connection) {
  const applied = await migrate(project, to);
  for (const name of applied) say(`${green("Applied")} ${name}`);
  await writeTypes(project, to);
  return applied;
}

async function deploy(project: Project, to: Connection, check: boolean) {
  const began = Date.now();
  generate(project);
  await applyMigrations(project, to);
  const wrong = check ? checkTypes(project) : null;
  if (wrong) throw new Said(`${wrong}\n\nNot deployed. (--no-check deploys anyway.)`);
  const code = await bundle(project);
  const done = await ask<Deployed>(to, "POST", "/deploy", { by: userInfo().username, code });
  const what = [
    count(done.functions, "function"),
    count(done.collections.length, "collection"),
    done.routes && `${done.routes} HTTP ${done.routes === 1 ? "address" : "addresses"}`,
    count(done.crons, "cron"),
    done.changes && `${done.changes} that ${done.changes === 1 ? "follows" : "follow"} your data`,
  ].filter(Boolean);
  say(
    `${green("Deployed")} ${what.join(", ") || "nothing yet"} ${grey(
      `(number ${done.id}, ${((Date.now() - began) / 1000).toFixed(1)} s)`,
    )}`,
  );
}

interface Log {
  id: number;
  at: string;
  function: string;
  kind: string;
  source: string;
  ms: number;
  error: string | null;
  lines: { level: string; text: string }[];
}

function show(log: Log) {
  const mark = log.error ? red("✗") : green("✓");
  say(`${grey(time(log.at))} ${mark} ${log.function} ${grey(`${log.ms} ms, ${log.source}`)}`);
  for (const { level, text } of log.lines) {
    const colour = level === "error" ? red : level === "warn" ? yellow : (one: string) => one;
    say(colour(text.replace(/^/gm, "    ")));
  }
  if (log.error) say(red(log.error.replace(/^/gm, "    ")));
}

/** Show what's new from now on, until stopped. */
async function follow(to: Connection, wanted: Record<string, string>) {
  const latest = await ask<Log[]>(to, "GET", "/logs");
  let after = latest[0]?.id ?? 0;
  for (;;) {
    const query = new URLSearchParams({ ...wanted, after: String(after) });
    try {
      for (const log of await ask<Log[]>(to, "GET", `/logs?${query}`)) {
        show(log);
        after = log.id;
      }
    } catch (error) {
      say(yellow((error as Error).message));
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function dev(project: Project, to: Connection, check: boolean) {
  let working = false;
  let again = false;
  const go = async () => {
    if (working) {
      again = true;
      return;
    }
    working = true;
    do {
      again = false;
      await deploy(project, to, check).catch((error) => {
        if (!(error instanceof Said)) throw error;
        say(red(error.message));
      });
    } while (again);
    working = false;
  };
  await go();
  say(grey(`Watching ${FOLDER}/. Ctrl+C stops.`));
  let soon: ReturnType<typeof setTimeout> | undefined;
  watch(project.folder, { recursive: true }, (_, file) => {
    if (!file || /(^|[\\/])_generated([\\/]|$)/.test(String(file))) return;
    clearTimeout(soon);
    soon = setTimeout(go, 100);
  });
  await follow(to, {});
}

const EXAMPLE = {
  "schema.ts": `import { collection, defineSchema, v } from "./_generated/server";

// What your collections hold. Deploying checks what's there already.
export default defineSchema({
  messages: collection({
    room: v.string(),
    author: v.string(),
    body: v.string(),
  }).index("room"),
});
`,
  "messages.ts": `import { mutation, query, v } from "./_generated/server";

// Pages that show this are updated each time it changes.
export const list = query({
  args: { room: v.string() },
  handler: (ctx, { room }) =>
    ctx.db.documents("messages").where("room", "eq", room).order("_createdAt", "desc").limit(50).list(),
});

export const send = mutation({
  args: { room: v.string(), body: v.string() },
  handler: (ctx, { room, body }) =>
    ctx.db.documents("messages").create({ room, body, author: ctx.auth.require() }),
});
`,
};

function init(project: Project) {
  if (existsSync(project.folder)) throw new Said(`There's already a ${FOLDER}/ folder here.`);
  mkdirSync(project.folder);
  for (const [name, text] of Object.entries(EXAMPLE)) {
    writeFileSync(join(project.folder, name), text);
  }
  generate(project);
  say(`Made ${FOLDER}/ with a schema and two functions. Now run: multivrs-db dev`);
}

function json(text: string | undefined): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Said(`${text} isn't JSON. Write it as '{"room":"general"}'.`);
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      as: { type: "string" },
      documents: { type: "boolean" },
      errors: { type: "boolean" },
      follow: { type: "boolean", short: "f" },
      function: { type: "string" },
      help: { type: "boolean", short: "h" },
      "no-check": { type: "boolean" },
    },
  });
  const [command, ...given] = positionals;
  if (!command || values.help) return say(HELP);
  const project = findProject();
  const needsFolder = ["dev", "deploy", "codegen"].includes(command);
  if (needsFolder && !existsSync(project.folder)) {
    throw new Said(`There's no ${FOLDER}/ folder yet. Make one with: multivrs-db init`);
  }
  const check = !values["no-check"];
  switch (command) {
    case "init":
      return init(project);
    case "codegen":
      return generate(project);
    case "deploy":
      return deploy(project, connection(project), check);
    case "dev":
      return dev(project, connection(project), check);
    case "migrate": {
      const [what, ...title] = given;
      if (what === "new") {
        if (!title.length) throw new Said('Say what it does: multivrs-db migrate new "add orders"');
        return say(relative(process.cwd(), newMigration(project, title.join(" "))));
      }
      const to = connection(project);
      if (what === "status") {
        for (const { at, here, name } of await migrationStates(project, to)) {
          const state = at ? `applied ${time(at)}` : yellow("not yet");
          say(`${name}  ${state}${here ? "" : yellow("  its file is gone")}`);
        }
        return;
      }
      if (what) throw new Said("Use: migrate, migrate new <title>, or migrate status");
      const applied = await applyMigrations(project, to);
      if (!applied.length) say("Nothing new to apply.");
      return;
    }
    case "types": {
      const tables = await writeTypes(project, connection(project));
      return say(`Wrote the types of ${count(tables, "table") || "no tables"}.`);
    }
    case "import":
    case "export": {
      const [name, file] = given;
      if (!name || !file)
        throw new Said(`Say which, and the file: multivrs-db ${command} orders orders.csv`);
      const place = { documents: Boolean(values.documents), name };
      const to = connection(project);
      const rows = values.documents ? "document" : "row";
      if (command === "export") {
        return say(
          `${green("Saved")} ${count(await exportRows(to, place, file), rows) || "nothing"} to ${file}`,
        );
      }
      const done = await importRows(to, place, file, (some, all) => {
        if (process.stdout.isTTY && all > some) process.stdout.write(`\r${some} of ${all}`);
      });
      return say(
        `${process.stdout.isTTY ? "\r" : ""}${green("Added")} ${count(done, rows) || "nothing"}`,
      );
    }
    case "run": {
      const [name, args] = given;
      if (!name) throw new Said("Say which function: multivrs-db run messages.list '{…}'");
      const auth = values.as ? { sub: values.as } : null;
      const path = `/run/${encodeURIComponent(name)}`;
      const body = { args: json(args), auth };
      return say(JSON.stringify(await ask(connection(project), "POST", path, body), null, 2));
    }
    case "logs": {
      const wanted = {
        ...(values.errors && { errors: "true" }),
        ...(values.function && { function: values.function }),
      };
      const to = connection(project);
      const logs = await ask<Log[]>(to, "GET", `/logs?${new URLSearchParams(wanted)}`);
      for (const log of logs.reverse()) show(log);
      if (values.follow) await follow(to, wanted);
      return;
    }
    case "jobs": {
      type Job = Record<"id" | "function" | "state" | "run_at", string> & { error: string | null };
      for (const job of await ask<Job[]>(connection(project), "GET", "/jobs")) {
        say(`${job.state.padEnd(9)} ${time(job.run_at)}  ${job.function}  ${grey(job.id)}`);
        if (job.error) say(red(job.error.replace(/^/gm, "    ")));
      }
      return;
    }
    case "env": {
      const [what, name = "", value] = given;
      const to = connection(project);
      const path = `/variables/${encodeURIComponent(name)}`;
      if (what === "list") {
        for (const one of await ask<{ name: string; value: string }[]>(to, "GET", "/variables")) {
          say(`${one.name}=${one.value}`);
        }
        return;
      }
      if (what === "set" && name && value !== undefined) await ask(to, "PUT", path, { value });
      else if (what === "unset" && name) await ask(to, "DELETE", path);
      else throw new Said("Use: env list, env set NAME value, or env unset NAME");
      return say(green("Saved. Your functions have it from now on."));
    }
    case "deployments": {
      type One = { id: number; at: string; by: string | null; functions: number; active: boolean };
      for (const one of await ask<One[]>(connection(project), "GET", "/deployments")) {
        const now = one.active ? green("  running now") : "";
        say(`${one.id}  ${time(one.at)}  ${one.functions} functions  ${one.by ?? ""}${now}`);
      }
      return;
    }
    case "rollback": {
      const id = Number(given[0]);
      if (!Number.isInteger(id)) throw new Said("Say which: multivrs-db rollback 12");
      await ask(connection(project), "POST", `/deployments/${id}/activate`);
      return say(green(`Number ${id} is running again.`));
    }
    default:
      throw new Said(`There's no ${command} command.\n\n${HELP}`);
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Said ? red(error.message) : error.stack}\n`);
  process.exit(1);
});
