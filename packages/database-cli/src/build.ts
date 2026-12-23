/** Turns their folder into one file to deploy, and the types it's used by. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { functionFiles, has, type Project, Said } from "./project";

export const NOTE = "// Written by `multivrs-db`. Commit it, but don't change it.\n";

export function write(path: string, text: string) {
  // Left alone when it's the same, so nothing that watches it wakes up.
  if (existsSync(path) && readFileSync(path, "utf8") === text) return;
  writeFileSync(path, text);
}

interface Tree {
  file?: string;
  inside: Map<string, Tree>;
}

/** `api`, with a file and a folder of the same name side by side in it. */
function shape(tree: Tree, visible: string, depth: number): string {
  const parts: string[] = [];
  if (tree.file) parts.push(`ReferencesTo<typeof ${tree.file}, "${visible}">`);
  if (tree.inside.size || !tree.file) {
    const pad = "  ".repeat(depth);
    const lines = [...tree.inside].map(
      ([name, one]) => `${pad}  ${JSON.stringify(name)}: ${shape(one, visible, depth + 1)};\n`,
    );
    parts.push(`{\n${lines.join("")}${pad}}`);
  }
  return parts.join(" & ");
}

/** The files in `_generated/` that make their functions known by type. */
export function generate(project: Project) {
  const out = join(project.folder, "_generated");
  mkdirSync(out, { recursive: true });
  const files = functionFiles(project);
  const root: Tree = { inside: new Map() };
  const names = files.map((file, at) => {
    let tree = root;
    for (const part of file.split("/")) {
      const next = tree.inside.get(part) ?? { inside: new Map() };
      tree.inside.set(part, next);
      tree = next;
    }
    tree.file = `file${at}`;
    return `import type * as file${at} from "../${file}";\n`;
  });
  write(
    join(out, "api.ts"),
    `${NOTE}import { type ReferencesTo, references } from "${project.sdk}/server";
${names.join("")}
/** Your functions, for your app to call. */
export const api = references<${shape(root, "public", 0)}>();

/** The ones only your other functions can call. */
export const internal = references<${shape(root, "internal", 0)}>();
`,
  );
  const typed = has(project, "schema");
  write(
    join(out, "server.ts"),
    `${NOTE}import { createFunctions } from "${project.sdk}/server";
${typed ? `import type { BodiesOf } from "${project.sdk}/server";\nimport type schema from "../schema";\n` : ""}
export * from "${project.sdk}/server";

export const {
  query, mutation, action,
  internalQuery, internalMutation, internalAction,
  cron, http, onChange,
} = createFunctions${typed ? "<typeof schema>" : ""}();
${
  typed
    ? `
type Bodies = BodiesOf<typeof schema>;

declare global {
  interface MultivrsDocuments extends Bodies {}
}
`
    : ""
}`,
  );
  const config = join(project.folder, "tsconfig.json");
  if (!existsSync(config)) {
    const options = {
      lib: ["ES2023", "DOM", "DOM.Iterable"],
      module: "ESNext",
      moduleResolution: "bundler",
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: "ES2023",
      // For node:crypto and the like, where the project has them.
      types: resolves(project, "@types/node/package.json") ? ["node"] : [],
    };
    write(config, `${JSON.stringify({ compilerOptions: options, include: ["."] }, null, 2)}\n`);
  }
}

/** All their functions with what they import, as one module. */
export async function bundle(project: Project): Promise<string> {
  const files = functionFiles(project);
  const extras = ["schema"].filter((name) => has(project, name));
  const entry = [
    `import { start } from "${project.sdk}/runtime";`,
    ...files.map((file, at) => `import * as file${at} from "./${file}";`),
    ...extras.map((name) => `import ${name} from "./${name}";`),
    `export default start({ ${files
      .map((file, at) => `${JSON.stringify(file)}: file${at}`)
      .join(", ")} }, { ${extras.join(", ")} });`,
  ].join("\n");
  const result = await build({
    bundle: true,
    conditions: ["worker", "browser", "import"],
    define: { "process.env.NODE_ENV": '"production"' },
    // Comes with the place it runs in.
    external: ["node:*"],
    format: "esm",
    keepNames: true,
    logLevel: "silent",
    mainFields: ["module", "main"],
    platform: "neutral",
    stdin: { contents: entry, loader: "ts", resolveDir: project.folder, sourcefile: "multivrs" },
    target: "es2023",
    write: false,
  }).catch((error: { errors?: Problem[] }) => {
    if (!error.errors) throw error;
    throw new Said(error.errors.map(problem).join("\n"));
  });
  return result.outputFiles[0]?.text ?? "";
}

interface Problem {
  text: string;
  location: { file: string; line: number; column: number } | null;
}

const problem = ({ location, text }: Problem) =>
  location ? `${location.file}:${location.line}:${location.column + 1}  ${text}` : text;

function resolves({ root }: Project, name: string): string | null {
  try {
    return createRequire(join(root, "package.json")).resolve(name);
  } catch {
    return null;
  }
}

/** What TypeScript has against it, or nothing. Also when there's no TypeScript. */
export function checkTypes(project: Project): string | null {
  const tsc = resolves(project, "typescript/bin/tsc");
  if (!tsc) return null;
  const done = spawnSync(process.execPath, [tsc, "--pretty", "false", "-p", project.folder], {
    cwd: project.root,
    encoding: "utf8",
  });
  return done.status === 0 ? null : (done.stdout || done.stderr).trim();
}
