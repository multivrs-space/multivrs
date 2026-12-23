/** A project with functions, deployed with the command line to a real database. */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createData } from "../../packages/data/src/index";
import { startApi } from "./api-harness";
import type { api as Api } from "./functions-app/multivrs/_generated/api";

const SOURCE = join(import.meta.dir, "functions-app");
const CLI = join(import.meta.dir, "../../packages/database-cli/src/main.ts");

/** What an install would put there, from what this repo has. */
function install(to: string) {
  const data = join(import.meta.dir, "../../packages/data");
  const modules = join(data, "node_modules");
  for (const [name, from] of [
    ["@multivrs/data", data],
    ["typescript", join(modules, "typescript")],
    ["@types/node", join(data, "../build-utils/node_modules/@types/node")],
  ] as const) {
    const path = join(to, "node_modules", name);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(realpathSync(from), path);
  }
}

export async function startFunctions(name: string) {
  const app = mkdtempSync(join(import.meta.dir, ".functions-app-"));
  cpSync(SOURCE, app, { filter: (file) => !file.includes("node_modules"), recursive: true });
  install(app);
  // Sandboxes start on another service, as they do for real.
  const probe = Bun.serve({ fetch: () => new Response(), hostname: "127.0.0.1", port: 0 });
  const address = `127.0.0.1:${probe.port}`;
  await probe.stop(true);
  const runner = Bun.spawn([process.env.DATABASES_TEST_RUNNER_BINARY ?? ""], {
    env: {
      RUNNER_DENO: process.env.DATABASES_TEST_DENO,
      RUNNER_LISTEN: address,
      RUNNER_TOKEN: "runner",
    },
    stderr: "inherit",
    stdout: "ignore",
  });
  const started = await startApi(name, {
    DATA_API_RUNNER: address,
    DATA_API_RUNNER_TOKEN: "runner",
  });
  const { database, owner } = started;
  const { secretKey } = await started.api.enableDatabaseApi(owner.id, database);
  const publicKey = (await started.api.getDatabaseApi(owner.id, database)).publicKey ?? "";
  await started.trust();
  await started.sql("CREATE TABLE orders (id serial PRIMARY KEY, note text, amount int)");

  async function cli(...args: string[]) {
    const done = Bun.spawn(["bun", CLI, ...args], {
      cwd: app,
      env: {
        ...process.env,
        MULTIVRS_DATABASE_API_URL: started.base,
        MULTIVRS_DATABASE_SECRET_KEY: secretKey,
        NO_COLOR: "1",
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(done.stdout).text(),
      new Response(done.stderr).text(),
    ]);
    return { code: await done.exited, err, out };
  }
  const stop = async () => {
    await started.stop();
    runner.kill();
    rmSync(app, { force: true, recursive: true });
  };
  const deployed = await cli("deploy");
  if (deployed.code) {
    await stop();
    throw new Error(deployed.err + deployed.out);
  }
  const { api }: { api: typeof Api } = await import(join(app, "multivrs/_generated/api.ts"));

  return {
    api,
    app,
    as: (person: string) =>
      createData({ key: publicKey, token: () => started.token(person), url: started.base }),
    cli,
    edit(file: string, change: (text: string) => string) {
      const path = join(app, "multivrs", file);
      writeFileSync(path, change(readFileSync(path, "utf8")));
    },
    open: createData({ key: publicKey, url: started.base }),
    owner: createData({ key: secretKey, url: started.base }),
    publicKey,
    secretKey,
    started,
    stop,
  };
}
