#!/usr/bin/env bun
/**
 * Builds the Multivrs SDKs into publishable copies and, with --publish,
 * publishes them to npm. In the repo the packages point at their source,
 * which the dashboard builds from; only the copy in each package's dist/ is
 * published, with compiled JavaScript and type definitions.
 *
 *   bun scripts/publish-sdk.ts                 build and check all of them
 *   bun scripts/publish-sdk.ts auth data       only these
 *   bun scripts/publish-sdk.ts --publish       build, then npm publish
 *   bun scripts/publish-sdk.ts --publish --otp=123456
 *                                              with your authenticator's code
 *
 * A version already on npm is skipped, so a run that stopped part way can
 * simply be run again.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const say = (line: string) => process.stdout.write(`${line}\n`);
const ALL = [
  "auth",
  "data",
  "storage",
  "realtime",
  "swift-rust",
  "nextjs",
  "react",
  "express",
  "hono",
];
const args = process.argv.slice(2);
const publish = args.includes("--publish");
const otp = args.find((arg) => arg.startsWith("--otp="));
const chosen = args.filter((arg) => !arg.startsWith("--"));
const packages = chosen.length ? chosen : ALL;

/** What each package page on npm says under its name. */
const README: Record<string, string> = {
  auth: `Sign-in for your app with Multivrs Auth: sign-in links, token checks, users, and Next.js helpers.

\`\`\`ts
import { multivrsAuth } from "@multivrs/auth/next";
\`\`\`

Create an Auth app in the Multivrs dashboard; its Connect page has the setup for your framework and your keys.`,
  data: `Read and change your Multivrs Database from the browser, held to each table's access rules.

\`\`\`ts
import { createData } from "@multivrs/data";
\`\`\`

Turn on the API for a database in the Multivrs dashboard; its API page has your address, keys and examples.`,
  storage: `Keep your users' files with Multivrs Storage: list, save, link and delete from your server, and upload straight from the browser.

\`\`\`ts
import { createStorage } from "@multivrs/storage";
import { upload } from "@multivrs/storage/client";
\`\`\`

Your project's Storage page in the Multivrs dashboard has your keys and examples.`,
  realtime: `Live messages and presence with Multivrs Realtime: passes and sending from your server, channels in the browser.

\`\`\`ts
import { createRealtime } from "@multivrs/realtime";
import { connect } from "@multivrs/realtime/client";
\`\`\`

Your project's Realtime page in the Multivrs dashboard has your keys and examples.`,
  "swift-rust": `Multivrs for swift-rust apps: sign-in and users, your database, files, realtime and email in one install.

\`\`\`ts
import { multivrsAuth } from "@multivrs/swift-rust";
import { dataAs } from "@multivrs/swift-rust/data";
\`\`\`

Create an Auth app in the Multivrs dashboard; its Connect page has the setup for swift-rust and your keys.`,
  nextjs: `Multivrs for Next.js apps: sign-in and users, your database, files, realtime and email in one install.

\`\`\`ts
import { multivrsAuth } from "@multivrs/nextjs";
import { dataAs } from "@multivrs/nextjs/data";
\`\`\`

Create an Auth app in the Multivrs dashboard; its Connect page has the setup for Next.js and your keys.`,
  react: `Multivrs for React: sign-in, the signed-in user, your database, uploads and realtime. Works inside an app with a server (swift-rust, Next.js, Express, Hono, Bun) or on its own in the browser.

\`\`\`tsx
import { MultivrsProvider, SignedIn, SignedOut, SignInButton, useUser } from "@multivrs/react";

<MultivrsProvider issuer="https://acme.auth.multivrs.space" clientId="app_…">
  <SignedOut><SignInButton /></SignedOut>
  <SignedIn><Dashboard /></SignedIn>
</MultivrsProvider>
\`\`\`

Leave out \`issuer\` and \`clientId\` when your server has the Multivrs sign-in routes.`,
  express: `Multivrs for Express: one middleware for sign-in, fresh tokens and protected paths, plus your database, files, realtime and email.

\`\`\`ts
import { getAuth, multivrsAuth } from "@multivrs/express";

const auth = multivrsAuth({ protect: ["/dashboard"] });
app.use(auth.middleware);
app.get("/dashboard", (req, res) => res.send(getAuth(req)?.userId));
\`\`\``,
  hono: `Multivrs for Hono: one middleware for sign-in, fresh tokens and protected paths, plus your database, files, realtime and email.

\`\`\`ts
import { getAuth, multivrsAuth } from "@multivrs/hono";

const auth = multivrsAuth({ protect: ["/dashboard"] });
app.use(auth.middleware);
app.get("/dashboard", (c) => c.text(getAuth(c)?.userId ?? ""));
\`\`\``,
};

/** Our own packages a package depends on, at the versions in this repo. */
function ownDependencies(source: { dependencies?: Record<string, string> }) {
  const entries = Object.keys(source.dependencies ?? {}).map((dep) => {
    if (!dep.startsWith("@multivrs/")) throw new Error(`Unexpected dependency ${dep}`);
    const dir = join(ROOT, "packages", dep.slice("@multivrs/".length));
    const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return [dep, `^${version}`];
  });
  return entries.length ? { dependencies: Object.fromEntries(entries) } : {};
}

async function run(cmd: string[], cwd: string) {
  const proc = Bun.spawn(cmd, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if ((await proc.exited) !== 0) throw new Error(`${cmd.join(" ")} failed in ${cwd}`);
}

/** Relative imports in type files, given the .js a Node resolver needs. */
function withExtensions(dir: string) {
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".d.ts")) continue;
    const path = join(dir, file);
    const text = readFileSync(path, "utf8").replace(
      /(from\s+["'])(\.\.?\/[^"']+?)(["'])/g,
      (_, open, spec, close) => `${open}${spec.endsWith(".js") ? spec : `${spec}.js`}${close}`,
    );
    writeFileSync(path, text);
  }
}

async function build(name: string) {
  const dir = join(ROOT, "packages", name);
  const source = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const out = join(dir, "dist");
  rmSync(out, { force: true, recursive: true });

  // "./next": "./src/next.ts" → entry src/next.ts, published as ./next.js.
  const entries = Object.entries<string>(source.exports).map(([subpath, file]) => ({
    subpath,
    file: file.replace(/^\.\//, ""),
    base: file.replace(/^\.\/src\//, "").replace(/\.ts$/, ""),
  }));

  await run(
    [
      "bun",
      "build",
      ...entries.map((entry) => entry.file),
      "--outdir",
      "dist",
      // Entries can import each other; keep dist/ laid out like src/.
      "--root",
      "src",
      "--target",
      "node",
      "--format",
      "esm",
      "--splitting",
      "--packages",
      "external",
    ],
    dir,
  );

  // A package made only of React client code (every entry starts with
  // "use client") keeps the directive on every built file, chunks included,
  // so Next.js and swift-rust treat it as client code.
  const client = entries.every((entry) =>
    /^\s*["']use client["']/.test(readFileSync(join(dir, entry.file), "utf8")),
  );
  if (client) {
    for (const file of readdirSync(out, { recursive: true }) as string[]) {
      if (!file.endsWith(".js")) continue;
      const path = join(out, file);
      const text = readFileSync(path, "utf8");
      if (!/^\s*["']use client["']/.test(text)) writeFileSync(path, `"use client";\n${text}`);
    }
  }

  const tsconfig = join(out, "tsconfig.types.json");
  writeFileSync(
    tsconfig,
    JSON.stringify({
      extends: join(dir, "tsconfig.json"),
      compilerOptions: {
        declaration: true,
        declarationMap: false,
        emitDeclarationOnly: true,
        noEmit: false,
        outDir: out,
        rootDir: join(dir, "src"),
        types: ["bun"],
      },
      include: [join(dir, "src")],
      exclude: [],
    }),
  );
  await run([join(ROOT, "node_modules/.bin/tsc"), "-p", tsconfig], dir);
  rmSync(tsconfig);
  withExtensions(out);

  const exports = Object.fromEntries(
    entries.map(({ subpath, base }) => [
      subpath,
      { types: `./${base}.d.ts`, import: `./${base}.js`, default: `./${base}.js` },
    ]),
  );
  const main = entries.find((entry) => entry.subpath === ".");
  if (!main) throw new Error(`${name}: no main export`);
  const published = {
    name: source.name,
    version: source.version,
    description: source.description,
    license: "MIT",
    type: "module",
    main: `./${main.base}.js`,
    types: `./${main.base}.d.ts`,
    exports,
    sideEffects: false,
    homepage: "https://multivrs.space",
    keywords: ["multivrs", name],
    ...ownDependencies(source),
    // Optional only where the package says so, as @multivrs/auth does for Next.js.
    ...(source.peerDependencies && { peerDependencies: source.peerDependencies }),
    ...(source.peerDependenciesMeta && { peerDependenciesMeta: source.peerDependenciesMeta }),
    publishConfig: { access: "public" },
  };
  writeFileSync(join(out, "package.json"), `${JSON.stringify(published, null, 2)}\n`);
  writeFileSync(join(out, "README.md"), `# ${source.name}\n\n${README[name]}\n`);

  for (const { base } of entries) {
    for (const file of [`${base}.js`, `${base}.d.ts`]) {
      if (!existsSync(join(out, file))) throw new Error(`${name}: missing ${file}`);
    }
  }
  return out;
}

for (const name of packages) {
  if (!ALL.includes(name)) throw new Error(`Unknown SDK: ${name}`);
  say(`\n— @multivrs/${name}`);
  const out = await build(name);
  if (!publish) {
    await run(["npm", "pack", "--dry-run"], out);
    continue;
  }
  const { version } = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
  const live = Bun.spawnSync(["npm", "view", `@multivrs/${name}@${version}`, "version"]);
  if (live.stdout.toString().trim() === version) {
    say(`@multivrs/${name}@${version} is already on npm; skipped.`);
    continue;
  }
  await run(["npm", "publish", ...(otp ? [otp] : [])], out);
}
say(publish ? "\nPublished." : "\nBuilt. Run again with --publish to put them on npm.");
