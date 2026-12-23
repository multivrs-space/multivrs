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
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const say = (line: string) => process.stdout.write(`${line}\n`);
const ALL = [
  "auth",
  "mail",
  "data",
  "storage",
  "realtime",
  "swift-rust",
  "nextjs",
  "react",
  "js",
  "vue",
  "svelte",
  "angular",
  "nuxt",
  "sveltekit",
  "react-router",
  "tanstack-start",
  "astro",
  "express",
  "hono",
  "fastify",
  "elysia",
  "database-cli",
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
  mail: `Send email from your server with Multivrs Mail, and check the webhooks that say what became of it.

\`\`\`ts
import { MultivrsMail } from "@multivrs/mail";

const mail = new MultivrsMail(); // reads MULTIVRS_API_KEY
const { data, error } = await mail.emails.send({
  from: "Acme <hello@yourdomain.com>",
  to: "ada@example.com",
  subject: "Welcome",
  text: "Glad you're here.",
});
\`\`\`

Your framework's own package has it too, such as @multivrs/nextjs/mail. The guide: https://multivrs.space/docs/mail/sending-emails`,
  "database-cli": `Functions, migrations, types and imports for your Multivrs Database, from the terminal.

\`\`\`bash
bunx @multivrs/database-cli init
bunx multivrs-db dev
\`\`\`

The guide: https://multivrs.space/docs/functions`,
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

<MultivrsProvider issuer="https://acme.auth.multivrs.app" clientId="app_…">
  <SignedOut><SignInButton /></SignedOut>
  <SignedIn><Dashboard /></SignedIn>
</MultivrsProvider>
\`\`\`

Leave out \`issuer\` and \`clientId\` when your server has the Multivrs sign-in routes.`,
  js: `Multivrs for any page, with no framework: sign-in with ready-made screens, the signed-in user, your database, uploads and realtime.

\`\`\`js
import { createMultivrs } from "@multivrs/js";

const multivrs = createMultivrs({ issuer: "https://acme.auth.multivrs.app", clientId: "app_…" });
multivrs.show("sign-in", document.querySelector("#sign-in"));
multivrs.subscribe((session) => console.log(session.userId));
\`\`\`

Leave out \`issuer\` and \`clientId\` when your server has the Multivrs sign-in routes.`,
  vue: `Multivrs for Vue: sign-in with ready-made components, the signed-in user, your database, uploads and realtime.

\`\`\`ts
import { createMultivrs } from "@multivrs/vue";

createApp(App)
  .use(createMultivrs({ issuer: "https://acme.auth.multivrs.app", clientId: "app_…" }))
  .mount("#app");
\`\`\`

\`\`\`vue
<SignedOut><SignInButton /></SignedOut>
<SignedIn><UserButton /></SignedIn>
\`\`\`

With Nuxt, use \`@multivrs/nuxt\`.`,
  svelte: `Multivrs for Svelte 5: sign-in with ready-made components, the signed-in user, your database, uploads and realtime.

\`\`\`svelte
<script>
  import { provideMultivrs, SignedIn, SignedOut, SignInButton, UserButton } from "@multivrs/svelte";

  provideMultivrs({ issuer: "https://acme.auth.multivrs.app", clientId: "app_…" });
</script>

<SignedOut><SignInButton /></SignedOut>
<SignedIn><UserButton /></SignedIn>
\`\`\`

With SvelteKit, use \`@multivrs/sveltekit\`.`,
  angular: `Multivrs for Angular: sign-in with ready-made components, the signed-in user as signals, your database, uploads and realtime.

\`\`\`ts
import { provideMultivrs } from "@multivrs/angular";

bootstrapApplication(App, {
  providers: [provideMultivrs({ issuer: "https://acme.auth.multivrs.app", clientId: "app_…" })],
});
\`\`\`

\`\`\`html
<button *mvSignedOut mvSignInButton>Sign in</button>
<mv-user-button *mvSignedIn />
\`\`\``,
  nuxt: `Multivrs for Nuxt: sign-in and users, your database, files, realtime and email in one module.

\`\`\`ts
export default defineNuxtConfig({
  modules: ["@multivrs/nuxt"],
  multivrs: { protect: ["/dashboard"] },
});
\`\`\``,
  sveltekit: `Multivrs for SvelteKit: sign-in and users, your database, files, realtime and email in one install.

\`\`\`ts
// src/hooks.server.ts
import { multivrsAuth } from "@multivrs/sveltekit";

export const { handle } = multivrsAuth({ protect: ["/dashboard"] });
\`\`\``,
  "react-router": `Multivrs for React Router: sign-in and users, your database, files, realtime and email in one install.

\`\`\`ts
// app/auth.server.ts
import { multivrsAuth } from "@multivrs/react-router";

export const auth = multivrsAuth({ protect: ["/dashboard"] });

// app/root.tsx
export const middleware = [auth.middleware];

// app/routes/api.auth.$.ts
export const loader = auth.handlers.loader;
export const action = auth.handlers.action;
\`\`\``,
  "tanstack-start": `Multivrs for TanStack Start: sign-in and users, your database, files, realtime and email in one install.

\`\`\`ts
// src/start.ts
import { multivrsAuth } from "@multivrs/tanstack-start";
import { createStart } from "@tanstack/react-start";

const auth = multivrsAuth({ protect: ["/dashboard"] });
export const startInstance = createStart(() => ({ requestMiddleware: [auth.middleware] }));
\`\`\``,
  astro: `Multivrs for Astro: sign-in and users, your database, files, realtime and email in one install.

\`\`\`ts
// src/middleware.ts
import { multivrsAuth } from "@multivrs/astro";

export const { onRequest } = multivrsAuth({ protect: ["/dashboard"] });
\`\`\`

Add your site's address to \`security.allowedDomains\` in \`astro.config.mjs\`, or Astro refuses to sign people out.`,
  fastify: `Multivrs for Fastify: one plugin for sign-in, fresh tokens and protected paths, plus your database, files, realtime and email.

\`\`\`ts
import { multivrsAuth } from "@multivrs/fastify";

const auth = multivrsAuth({ protect: ["/dashboard"] });
await app.register(auth.plugin);
app.get("/dashboard", (request) => request.auth?.userId);
\`\`\``,
  elysia: `Multivrs for Elysia: one plugin for sign-in, fresh tokens and protected paths, plus your database, files, realtime and email.

\`\`\`ts
import { multivrsAuth } from "@multivrs/elysia";

const auth = multivrsAuth({ protect: ["/dashboard"] });
new Elysia().use(auth.plugin).get("/dashboard", ({ auth }) => auth?.userId);
\`\`\``,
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
/** The only ones not ours that people install with these. */
const ELSEWHERE = new Set(["esbuild"]);

function ownDependencies(source: { dependencies?: Record<string, string> }) {
  const entries = Object.keys(source.dependencies ?? {}).map((dep) => {
    if (ELSEWHERE.has(dep)) return [dep, source.dependencies?.[dep]];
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

/** Relative imports in these files, given the .js a Node resolver needs. */
function withExtensions(dir: string, files: RegExp) {
  for (const file of readdirSync(dir, { recursive: true }) as string[]) {
    if (!files.test(file)) continue;
    const path = join(dir, file);
    const text = readFileSync(path, "utf8").replace(
      /((?:from|import)\s*\(?\s*["'])(\.\.?\/[^"']+?)(["'])/g,
      (_, open, spec, close) =>
        `${open}${/\.(js|svelte)$/.test(spec) ? spec : `${spec}.js`}${close}`,
    );
    writeFileSync(path, text);
  }
}

interface Bundling {
  /** Svelte's: each file as it is, since the app's own build compiles them. */
  svelte?: boolean;
  /** Angular's own compiler makes the JavaScript and the types. */
  angular?: boolean;
  /** Packages whose code goes in, so nobody has to install them. */
  inline?: string[];
  /** One package in the place of another. */
  alias?: Record<string, string>;
}

/** Every entry as JavaScript in dist/, laid out like src/, sharing chunks. */
async function compile(dir: string, entries: string[], bundling?: Bundling) {
  if (bundling?.angular) return; // Along with its types, below.
  if (bundling?.svelte) {
    const src = join(dir, "src");
    const files = readdirSync(src, { recursive: true }) as string[];
    const modules = files.filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"));
    await run(
      [
        join(ROOT, "packages/js/node_modules/.bin/esbuild"),
        "--outbase=src",
        "--outdir=dist",
        "--format=esm",
        "--target=es2022",
        ...modules.map((file) => `src/${file}`),
      ],
      dir,
    );
    for (const file of files) {
      if (!/\.svelte(\.d\.ts)?$/.test(file)) continue;
      const to = join(dir, "dist", file);
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(src, file), to);
    }
    withExtensions(join(dir, "dist"), /\.(js|svelte)$/);
    return;
  }
  await run(
    [
      join(ROOT, "packages/js/node_modules/.bin/esbuild"),
      "--bundle",
      "--splitting",
      "--format=esm",
      "--target=es2022",
      "--jsx=automatic",
      "--outbase=src",
      "--outdir=dist",
      // The screens of @multivrs/js are our React ones on a renderer of 5 KB.
      ...(bundling
        ? [
            "--minify-syntax",
            "--platform=browser",
            '--define:process.env.NODE_ENV="production"',
            ...Object.entries(bundling.alias ?? {}).map(([from, to]) => `--alias:${from}=${to}`),
            ...externalsOf(dir).map((one) => `--external:${one}`),
          ]
        : ["--platform=node", "--packages=external"]),
      ...entries,
    ],
    dir,
  );
}

/** What someone installs beside it. */
function externalsOf(dir: string): string[] {
  const source = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  return Object.keys({ ...source.dependencies, ...source.peerDependencies });
}

/** "./src/next.ts" is `next`. */
const baseOf = (file = "") => file.replace(/^\.\/src\//, "").replace(/\.ts$/, "");

async function build(name: string) {
  const dir = join(ROOT, "packages", name);
  const source = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const out = join(dir, "dist");
  rmSync(out, { force: true, recursive: true });
  mkdirSync(out);

  // "./next": "./src/next.ts" → entry src/next.ts, published as ./next.js.
  // One name may be other code in the browser than on the server, by condition.
  const entries = Object.entries<string | Record<string, string>>(source.exports).map(
    ([subpath, given]) => {
      const conditions = typeof given === "string" ? { default: given } : given;
      return { subpath, conditions, base: baseOf(conditions.types ?? conditions.default) };
    },
  );
  const files = [...new Set(entries.flatMap((entry) => Object.values(entry.conditions)))].map(
    (file) => ({ file: file.replace(/^\.\//, ""), base: baseOf(file) }),
  );

  await compile(
    dir,
    files.map((entry) => entry.file),
    source.sdk,
  );

  // A package made only of React client code (every entry starts with
  // "use client") keeps the directive on every built file, chunks included,
  // so Next.js and swift-rust treat it as client code.
  // Entries that only pass on another package's code are left as they are.
  const passed = new Set<string>();
  const client = files.every((entry) => {
    const text = readFileSync(join(dir, entry.file), "utf8");
    if (/^\s*["']use client["']/.test(text)) return true;
    if (!/^(\/\/.*\n|\s)*export \* from "@multivrs\/[^"]+";\s*$/.test(text)) return false;
    passed.add(`${entry.base}.js`);
    return true;
  });
  if (client) {
    for (const file of readdirSync(out, { recursive: true }) as string[]) {
      if (!file.endsWith(".js") || passed.has(file)) continue;
      const path = join(out, file);
      const text = readFileSync(path, "utf8");
      if (!/^\s*["']use client["']/.test(text)) writeFileSync(path, `"use client";\n${text}`);
    }
  }

  // Elsewhere, only the entries that say so: the rest is the server's.
  for (const entry of files) {
    if (!/^\s*["']use client["']/.test(readFileSync(join(dir, entry.file), "utf8"))) continue;
    const path = join(out, `${entry.base}.js`);
    const text = readFileSync(path, "utf8");
    if (!/^\s*["']use client["']/.test(text)) writeFileSync(path, `"use client";\n${text}`);
  }

  const tsconfig = join(out, "tsconfig.types.json");
  writeFileSync(
    tsconfig,
    JSON.stringify({
      extends: join(dir, "tsconfig.json"),
      compilerOptions: {
        declaration: true,
        declarationMap: false,
        emitDeclarationOnly: !source.sdk?.angular,
        noEmit: false,
        outDir: out,
        rootDir: join(dir, "src"),
        types: ["bun"],
      },
      include: [join(dir, "src")],
      exclude: [],
    }),
  );
  const compiler = source.sdk?.angular
    ? join(dir, "node_modules/.bin/ngc")
    : join(ROOT, "node_modules/.bin/tsc");
  await run([compiler, "-p", tsconfig], dir);
  rmSync(tsconfig);
  withExtensions(out, source.sdk?.angular ? /\.(d\.ts|js)$/ : /\.d\.ts$/);

  const exports = Object.fromEntries(
    entries.map(({ subpath, base, conditions }) => [
      subpath,
      {
        types: `./${base}.d.ts`,
        ...Object.fromEntries(
          Object.entries(conditions)
            .filter(([when]) => when !== "types" && when !== "default")
            .map(([when, file]) => [when, `./${baseOf(file)}.js`]),
        ),
        // How an app's build knows there are components to compile.
        ...(source.sdk?.svelte && { svelte: `./${base}.js` }),
        default: `./${baseOf(conditions.default)}.js`,
      },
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
    main: `./${baseOf(main.conditions.default)}.js`,
    types: `./${main.base}.d.ts`,
    exports,
    ...(source.bin && {
      bin: Object.fromEntries(
        Object.entries<string>(source.bin).map(([as, file]) => [as, `./${baseOf(file)}.js`]),
      ),
    }),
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

  for (const { base } of files) {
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
