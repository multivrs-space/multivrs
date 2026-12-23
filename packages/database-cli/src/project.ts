/** The customer's project: their functions, their packages and their keys. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export const FOLDER = "multivrs";

/** A message for the person, without a stack. */
export class Said extends Error {}

export interface Project {
  root: string;
  folder: string;
  /** What their files import from, such as `@multivrs/nextjs/data`. */
  sdk: string;
}

/** Frameworks come before what they're built on, as an app may have both. */
const SDKS = [
  "swift-rust",
  "nextjs",
  "react-router",
  "tanstack-start",
  "nuxt",
  "sveltekit",
  "astro",
  "express",
  "hono",
  "fastify",
  "elysia",
  "react",
  "vue",
  "svelte",
  "angular",
  "js",
].map((one) => `@multivrs/${one}`);

export function findProject(from = process.cwd()): Project {
  for (let root = resolve(from); ; root = resolve(root, "..")) {
    const file = join(root, "package.json");
    if (existsSync(file)) {
      const { dependencies, devDependencies } = JSON.parse(readFileSync(file, "utf8"));
      const all = { ...dependencies, ...devDependencies };
      const framework = SDKS.find((name) => all[name]);
      if (!framework && !all["@multivrs/data"]) {
        throw new Said(
          "Add the Multivrs package for your framework first, such as @multivrs/nextjs or @multivrs/swift-rust.",
        );
      }
      return {
        root,
        folder: join(root, FOLDER),
        sdk: framework ? `${framework}/data` : "@multivrs/data",
      };
    }
    if (root === resolve(root, "..")) {
      throw new Said("There's no package.json here or above. Run this in your project.");
    }
  }
}

/** The files with functions in them, as `messages` or `admin/users`. */
export function functionFiles({ folder }: Project): string[] {
  return (readdirSync(folder, { recursive: true }) as string[])
    .map((file) => file.split(sep).join("/"))
    .filter(
      (file) =>
        /\.[jt]sx?$/.test(file) &&
        !/\.(d|test|spec|config)\.[jt]sx?$/.test(file) &&
        !/(^|\/)(_generated|node_modules)\//.test(file),
    )
    .map((file) => file.replace(/\.[jt]sx?$/, ""))
    .filter((file) => file !== "schema")
    .sort();
}

export const has = ({ folder }: Project, name: string) =>
  ["ts", "js", "tsx", "jsx"].some((end) => existsSync(join(folder, `${name}.${end}`)));

/** As the shell has it, or else the project's own env files, the nearest first. */
function setting({ root }: Project, name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  for (const file of [".env.local", ".env"]) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const [, key, value] = /^\s*(?:export\s+)?([\w]+)\s*=\s*(.*?)\s*$/.exec(line) ?? [];
      if (key === name && value) return value.replace(/^(["'])(.*)\1$/, "$2");
    }
  }
}

export interface Connection {
  url: string;
  key: string;
}

export function connection(project: Project): Connection {
  const url = setting(project, "MULTIVRS_DATABASE_API_URL");
  const key = setting(project, "MULTIVRS_DATABASE_SECRET_KEY");
  if (url && key) return { key, url: url.replace(/\/+$/, "") };
  throw new Said(
    `Put these in ${relative(process.cwd(), join(project.root, ".env.local"))}, from your database's API page:
  MULTIVRS_DATABASE_API_URL=https://…
  MULTIVRS_DATABASE_SECRET_KEY=sk_data_…
Don't commit that file: the secret key opens the whole database.`,
  );
}

/** One request about their functions, as the database's owner. */
export const ask = async <T>(to: Connection, method: string, path: string, body?: unknown) =>
  (await askAny<{ data: T }>(to, method, `/functions${path}`, body)).data;

export async function askAny<T>(
  { key, url }: Connection,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${url}${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/json", "x-api-key": key },
    method,
  }).catch((error) => {
    throw new Said(`${url} didn't answer: ${(error.cause ?? error).message}`);
  });
  const answer = (await response.json().catch(() => null)) as
    | (T & { error?: { message: string } })
    | null;
  if (response.ok && answer) return answer;
  throw new Said(answer?.error?.message ?? `${url} answered ${response.status}`);
}
