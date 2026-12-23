import type {
  FrameworkGuide,
  GuideStep,
} from "@/features/dashboard/components/CodeGuide";
import type { DatabaseApi } from "@/features/dashboard/types/database-api.types";
import {
  FRAMEWORKS,
  type GuideFramework,
  type GuideLanguage,
  LANGUAGES,
} from "../guide-frameworks";

type Kind = Exclude<GuideFramework["kind"], "server">;

/** These have no server of their own to keep the sign-in settings. */
const BROWSER_ONLY = /\/(react|vue|svelte|angular)$/;
const rules = (sdk: string) =>
  BROWSER_ONLY.test(sdk)
    ? "With your Auth app's issuer and clientId here too, your rules see who's signed in."
    : "Your rules see whoever is signed in.";

/** Where an app is told about the database, once. */
const PROVIDE: Record<Kind, (sdk: string) => string> = {
  react: (sdk) => `"use client";
import { MultivrsProvider } from "${sdk}";
import { database } from "./database";

// Around your app, once. ${rules(sdk)}
export function Providers({ children }) {
  return <MultivrsProvider data={database}>{children}</MultivrsProvider>;
}`,
  vue: (sdk) =>
    sdk.endsWith("/nuxt")
      ? `import { database } from "./app/lib/database";

export default defineNuxtConfig({
  modules: ["@multivrs/nuxt"],
  multivrs: { data: database },
});`
      : `import { createMultivrs } from "${sdk}";
import { createApp } from "vue";
import App from "./App.vue";
import { database } from "./lib/database";

// ${rules(sdk)}
createApp(App).use(createMultivrs({ data: database })).mount("#app");`,
  svelte: (sdk) => `<script lang="ts">
  import { provideMultivrs } from "${sdk}";
  import { database } from "$lib/database";

  let { children } = $props();
  // ${rules(sdk)}
  provideMultivrs({ data: database });
</script>

{@render children()}`,
  angular: (
    sdk,
  ) => `import { bootstrapApplication } from "@angular/platform-browser";
import { provideMultivrs } from "${sdk}";
import { App } from "./app/app";
import { database } from "./app/database";

// ${rules(sdk)}
bootstrapApplication(App, {
  providers: [provideMultivrs({ data: database })],
});`,
};

function provideFile({ components, kind, name }: GuideFramework): string {
  if (name === "Nuxt") return "nuxt.config.ts";
  if (kind === "vue") return "src/main.ts";
  if (name === "SvelteKit") return "src/routes/+layout.svelte";
  if (kind === "svelte") return "src/App.svelte";
  if (kind === "angular") return "src/main.ts";
  return `${components.replace("components/", "lib/")}providers.tsx`;
}

/** A list that stays up to date. */
const LIST: Record<Kind, (sdk: string, table: string) => string> = {
  react: (sdk, table) => `"use client";
import { useData, useLive } from "${sdk}/data";

export function List() {
  const data = useData();
  // Changes show up by themselves.
  const { rows } = useLive(data.table("${table}").order("id", "desc").limit(20));
  return rows?.map((row) => <p key={row.id}>{row.id}</p>);
}`,
  vue: (sdk, table) => `<script setup lang="ts">
import { useData, useLive } from "${sdk}/data";

const data = useData();
// Changes show up by themselves.
const { rows } = useLive(() => data.table("${table}").order("id", "desc").limit(20));
</script>

<template>
  <p v-for="row in rows" :key="row.id">{{ row.id }}</p>
</template>`,
  svelte: (sdk, table) => `<script lang="ts">
  import { useData, useLive } from "${sdk}/data";

  const data = useData();
  // Changes show up by themselves.
  const list = useLive(() => data.table("${table}").order("id", "desc").limit(20));
</script>

{#each list.rows ?? [] as row (row.id)}<p>{row.id}</p>{/each}`,
  angular: (sdk, table) => `import { Component } from "@angular/core";
import { injectData, injectLive } from "${sdk}/data";

@Component({
  selector: "app-list",
  template: \`@for (row of list.rows(); track row.id) { <p>{{ row.id }}</p> }\`,
})
export class List {
  data = injectData();
  // Changes show up by themselves.
  list = injectLive(() => this.data.table("${table}").order("id", "desc").limit(20));
}`,
};

const LIST_FILE: Record<Kind, string> = {
  angular: "list.ts",
  react: "List.tsx",
  svelte: "List.svelte",
  vue: "List.vue",
};

const READS: Record<GuideLanguage, (table: string) => string> = {
  Python: (table) =>
    `rows = data.table("${table}").order("id", "desc").limit(20).rows()`,
  Go: (table) =>
    `rows, err := multivrs.Rows[Row](ctx, client.Data.Table("${table}").Order("id", "desc").Limit(20))`,
  Ruby: (table) =>
    `rows = data.table("${table}").order("id", "desc").limit(20).rows`,
  PHP: (table) =>
    `$rows = $data->table('${table}')->order('id', 'desc')->limit(20)->rows();`,
  ".NET": (table) =>
    `var rows = await data.Table("${table}").OrderBy("id", Order.Desc).Limit(20).RowsAsync<Row>();`,
  Java: (table) =>
    `var rows = data.table("${table}").order("id", Order.DESC).limit(20).rows(Row.class);`,
  Rust: (table) =>
    `let rows: Vec<Row> = data.table("${table}").order("id", Order::Desc).limit(20).rows().await?;`,
};

/** Code for this database in each framework, naming one of its own tables. */
export function apiGuides(
  api: DatabaseApi,
  /** People sign in with Multivrs Auth, so the provider knows who they are. */
  withAuth: boolean,
): FrameworkGuide[] {
  const table =
    api.tables.find((one) => one.open && one.live)?.name ??
    api.tables.find((one) => one.open)?.name ??
    api.tables[0]?.name ??
    "notes";
  const settings = `url: "${api.url}",
  key: "${api.publicKey}",${
    withAuth
      ? ""
      : `
  // The signed-in person, so the rules know who's asking.
  token: () => getAccessToken(),`
  }`;
  const server = `url: process.env.MULTIVRS_DATABASE_API_URL!,
  key: process.env.MULTIVRS_DATABASE_SECRET_KEY!,`;

  const change: GuideStep = {
    label: "Change",
    file: "any file",
    code: `const made = await data.table("${table}").create({ … });

await data.table("${table}").where("id", "eq", made.id).update({ … });
await data.table("${table}").where("id", "eq", made.id).delete();`,
  };
  const client = (sdk: string, how: string) =>
    `import { createData } from "${sdk}/data";

export const data = createData({
  ${how}
});`;
  const read = `const query = data.table("${table}").order("id", "desc").limit(20);

const rows = await query.rows();`;

  const guide = (framework: GuideFramework): FrameworkGuide => {
    const { components, kind, name, sdk } = framework;
    const install = `bun add ${sdk}`;
    if (kind === "server")
      return {
        name,
        install,
        steps: [
          { label: "Connect", file: "src/data.ts", code: client(sdk, server) },
          { label: "Read", file: "src/list.ts", code: read },
          change,
        ],
      };
    const lib =
      kind === "react" || kind === "vue"
        ? components.replace("components/", "lib/")
        : components;
    return {
      name,
      install,
      steps: [
        {
          label: "Connect",
          file: `${lib}database.ts`,
          code: `// Both are safe in a page: your rules decide what they can do.
export const database = {
  ${settings}
};`,
        },
        {
          label: "Provide",
          file: provideFile(framework),
          code: PROVIDE[kind](sdk),
        },
        {
          label: "Read",
          file: `${components}${LIST_FILE[kind]}`,
          code: LIST[kind](sdk, table),
        },
        change,
      ],
    };
  };

  return [
    ...FRAMEWORKS.map(guide),
    {
      name: "JavaScript",
      install: "bun add @multivrs/js",
      steps: [
        {
          label: "Connect",
          file: "data.js",
          code: client("@multivrs/js", settings),
        },
        {
          label: "Read",
          file: "list.js",
          code: `${read}

// Or keep them up to date.
const live = query.live((rows) => show(rows));
live.stop();`,
        },
        change,
      ],
    },
    ...Object.entries(LANGUAGES).map(([name, { file, install, start }]) => ({
      name,
      install,
      steps: [
        {
          label: "Read",
          file,
          code: `${start}\n\n${READS[name as GuideLanguage](table)}`,
        },
      ],
    })),
    {
      name: "HTTP",
      steps: [
        {
          label: "Read",
          file: "Terminal",
          code: `curl "${api.url}/v1/${table}?order=id.desc&limit=20" \\
  -H "x-api-key: ${api.publicKey}"`,
        },
      ],
    },
  ];
}
