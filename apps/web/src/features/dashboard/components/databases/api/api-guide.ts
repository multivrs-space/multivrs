import type {
  FrameworkGuide,
  GuideStep,
} from "@/features/dashboard/components/CodeGuide";
import type { DatabaseApi } from "@/features/dashboard/types/database-api.types";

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
  key: "${api.publicKey}",`;
  const token = `  // The signed-in person, so the rules know who's asking.
  token: () => getAccessToken(),`;

  const change: GuideStep = {
    label: "Change",
    file: "In your component",
    code: `const made = await data.table("${table}").create({ … });

await data.table("${table}").where("id", "eq", made.id).update({ … });
await data.table("${table}").where("id", "eq", made.id).delete();`,
  };

  const react = (
    name: string,
    sdk: string,
    /** Where the provider and the database's hooks come from. */
    provider: string,
    hooks: string,
    root: string,
  ): FrameworkGuide => ({
    name,
    install: `bun add ${sdk}`,
    steps: [
      withAuth
        ? {
            label: "Connect",
            file: `${root}components/Providers.tsx`,
            code: `"use client";
import { MultivrsProvider } from "${provider}";

const database = {
  ${settings}
};

// Around your app, once. Your rules see whoever is signed in.
export function Providers({ children }) {
  return <MultivrsProvider data={database}>{children}</MultivrsProvider>;
}`,
          }
        : {
            label: "Connect",
            file: `${root}lib/data.ts`,
            code: `"use client";
import { createData } from "${hooks}";

export const data = createData({
  ${settings}
${token}
});`,
          },
      {
        label: "Read",
        file: `${root}components/List.tsx`,
        code: `"use client";
import { ${withAuth ? "useData, useLive" : "useLive"} } from "${hooks}";
${withAuth ? "" : 'import { data } from "@/lib/data";\n'}
export function List() {
${withAuth ? "  const data = useData();\n" : ""}  // With Live on for this table, changes show up by themselves.
  const { rows } = useLive(
    data.table("${table}").order("id", "desc").limit(20),
  );
  return rows?.map((row) => <p key={row.id}>{row.id}</p>);
}`,
      },
      change,
    ],
  });

  return [
    react(
      "swift-rust",
      "@multivrs/swift-rust",
      "@multivrs/swift-rust/react",
      "@multivrs/swift-rust/data/client",
      "src/",
    ),
    react(
      "Next.js",
      "@multivrs/nextjs",
      "@multivrs/nextjs/react",
      "@multivrs/nextjs/data/client",
      "",
    ),
    react(
      "React",
      "@multivrs/react",
      "@multivrs/react",
      "@multivrs/react/data",
      "src/",
    ),
    {
      name: "Other JavaScript",
      install: "bun add @multivrs/data",
      steps: [
        {
          label: "Connect",
          file: "data.js",
          code: `import { createData } from "@multivrs/data";

export const data = createData({
  ${settings}
${token}
});`,
        },
        {
          label: "Read",
          file: "list.js",
          code: `const query = data.table("${table}").order("id", "desc").limit(20);

const rows = await query.rows();

// Or keep them up to date, with Live on for this table.
const live = query.live((rows) => show(rows));
live.stop();`,
        },
        { ...change, file: "any file" },
      ],
    },
    {
      name: "Any language",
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
