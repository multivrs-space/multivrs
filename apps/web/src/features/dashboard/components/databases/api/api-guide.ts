import type { GuideStep } from "@/features/dashboard/components/CodeGuide";
import type { DatabaseApi } from "@/features/dashboard/types/database-api.types";

/** Code for this database, naming one of its own tables. */
export function apiGuide(api: DatabaseApi): GuideStep[] {
  const table =
    api.tables.find((one) => one.open)?.name ?? api.tables[0]?.name ?? "notes";
  return [
    {
      label: "Connect",
      file: "lib/data.ts",
      code: `import { createData } from "@multivrs/data";

export const data = createData({
  url: "${api.url}",
  key: "${api.publicKey}",
  // The signed-in person, so the rules know who's asking.
  token: () => getAccessToken(),
});`,
    },
    {
      label: "Read",
      file: "components/List.tsx",
      code: `const rows = await data
  .table("${table}")
  .order("id", "desc")
  .limit(20)
  .rows();`,
    },
    {
      label: "Change",
      file: "components/Form.tsx",
      code: `const made = await data.table("${table}").create({ … });

await data.table("${table}").where("id", "eq", made.id).update({ … });
await data.table("${table}").where("id", "eq", made.id).delete();`,
    },
    {
      label: "Any language",
      file: "Terminal",
      code: `curl "${api.url}/v1/${table}?order=id.desc&limit=20" \\
  -H "x-api-key: ${api.publicKey}"`,
    },
  ];
}
