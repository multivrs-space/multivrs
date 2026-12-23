/** What tables can be asked, their types, migrations, and rows in and out of files. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { enabled } from "./env";
import { startFunctions } from "./functions-harness";

let run: Awaited<ReturnType<typeof startFunctions>>;
// Without types, as someone who hasn't made them.
const table = (name: string) => run.owner.table<any>(name as string);

beforeAll(async () => {
  if (!enabled) return;
  run = await startFunctions("tables");
  mkdirSync(join(run.app, "multivrs/migrations"));
  writeFileSync(
    join(run.app, "multivrs/migrations/001_shop.sql"),
    `CREATE TYPE status AS ENUM ('open', 'paid');
     CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL, owner text, invited_by int REFERENCES customers);
     CREATE TABLE sales (id serial PRIMARY KEY, customer_id int REFERENCES customers, status status NOT NULL, total numeric NOT NULL, note text);
     CREATE TABLE items (id serial PRIMARY KEY, sale_id int NOT NULL REFERENCES sales ON DELETE CASCADE, title text NOT NULL, price int NOT NULL, tags text[] NOT NULL DEFAULT '{}');`,
  );
}, 120_000);

afterAll(() => run?.stop());

describe.if(enabled)("tables", () => {
  test("migrations apply once, in order, and never by half", async () => {
    expect((await run.cli("migrate", "status")).out).toContain("001_shop.sql  not yet");
    const first = await run.cli("migrate");
    expect(first).toMatchObject({ code: 0, out: "Applied 001_shop.sql\n" });
    expect((await run.cli("migrate")).out).toBe("Nothing new to apply.\n");

    const file = (await run.cli("migrate", "new", "Add a phone number")).out.trim();
    expect(file).toMatch(/multivrs\/migrations\/\d{14}_add_a_phone_number\.sql$/);
    const path = join(run.app, file);
    writeFileSync(path, "ALTER TABLE customers ADD phone text; ALTER TABLE nope ADD x int;");
    const failed = await run.cli("migrate");
    expect(failed.code).toBe(1);
    expect(failed.err).toContain('relation "nope" does not exist');
    writeFileSync(path, "ALTER TABLE customers ADD phone text;");
    // Had half of it stayed, this would fail.
    expect((await run.cli("deploy")).out).toContain("Applied 2");
    writeFileSync(path, "ALTER TABLE customers ADD phone int;");
    expect((await run.cli("migrate")).err).toContain("was changed after it was applied");
    writeFileSync(path, "ALTER TABLE customers ADD phone text;");
    const stranger = await fetch(`${run.started.base}/database/migrations`, {
      headers: { "x-api-key": run.publicKey },
    });
    expect(stranger.status).toBe(403);
  });

  test("types say what's in them and what goes with what", async () => {
    const types = readFileSync(join(run.app, "multivrs/_generated/tables.ts"), "utf8");
    expect(types).toContain('status: "open" | "paid";');
    expect(types).toContain("customer_id: number | null;");
    expect(types).toContain("tags: string[];");
    expect(types).toMatch(/ {4}sales: \{\n {6}customers: "one";\n {6}items: "many";\n {4}\};/);
    // The compiler agrees with them, inside functions and outside.
    writeFileSync(
      join(run.app, "multivrs/shop.ts"),
      `import { query } from "./_generated/server";
export const open = query({
  handler: async (ctx) => {
    const sales = await ctx.db.table("sales").with("customers").with("items", (i) => i.select("price")).rows();
    const name: string | undefined = sales[0]?.customers?.name;
    const prices: number[] = sales.flatMap((sale) => sale.items.map(({ price }) => price));
    // @ts-expect-error there's no such column
    ctx.db.table("sales").where("nope", "eq", 1);
    // @ts-expect-error a query only reads
    ctx.db.table("sales").where("id", "eq", 1).delete;
    return { name, prices, status: sales[0]?.status satisfies "open" | "paid" | undefined };
  },
});`,
    );
    expect(await run.cli("deploy")).toMatchObject({ code: 0 });
  });

  test("reads other tables along with one", async () => {
    await table("customers").insert([
      { name: "Ada", owner: "ada", invited_by: null },
      { name: "Bo", owner: "bo", invited_by: 1 },
    ]);
    await table("sales").insert([
      { customer_id: 1, note: "Fast delivery, please", status: "paid", total: 30 },
      { customer_id: 2, note: "leave with Bob's neighbour", status: "open", total: 5.5 },
      { customer_id: null, note: null, status: "paid", total: 1 },
    ]);
    await table("items").insert([
      { price: 10, sale_id: 1, title: "Cup" },
      { price: 20, sale_id: 1, title: "Plate" },
      { price: 5, sale_id: 2, title: "Spoon" },
    ]);
    const sales = await table("sales")
      .select("id")
      .with("customers", (one: any) => one.select("name"), { as: "buyer" })
      .with("items", (items: any) =>
        items.select("title").order("price", "desc").where("price", "gt", 4),
      )
      .order("id")
      .rows();
    expect(sales).toEqual([
      { buyer: { name: "Ada" }, id: 1, items: [{ title: "Plate" }, { title: "Cup" }] },
      { buyer: { name: "Bo" }, id: 2, items: [{ title: "Spoon" }] },
      { buyer: null, id: 3, items: [] },
    ]);
    // Further on, and a table that points at itself.
    const [ada] = await table("customers")
      .where("id", "eq", 1)
      .select("name")
      .with("sales", (some: any) =>
        some.select("id").with("items", (i: any) => i.limit(1).select("id")),
      )
      .with("customers", (some: any) => some.select("name"), { as: "invited", many: true })
      .rows();
    expect(ada).toEqual({
      invited: [{ name: "Bo" }],
      name: "Ada",
      sales: [{ id: 1, items: [{ id: 1 }] }],
    });
    expect(table("items").with("customers").rows()).rejects.toThrow("no foreign key");
    expect(await table("sales").with("items").where("id", "eq", 1).count()).toBe(1);
  });

  test("either of several, words, and totals", async () => {
    const ids = async (query: any) => (await query.rows()).map(({ id }: { id: number }) => id);
    const sales = table("sales").order("id");
    expect(
      await ids(
        sales.whereAny([
          ["total", "lt", 2],
          ["customer_id", "in", [2]],
        ]),
      ),
    ).toEqual([2, 3]);
    expect(
      await ids(
        sales.where("status", "eq", "paid").whereAny([
          ["note", "is", null],
          ["id", "eq", 2],
        ]),
      ),
    ).toEqual([3]);
    expect(await ids(table("sales").search("delivery fast", ["note"]))).toEqual([1]);
    expect(await ids(table("sales").search("neigh", ["note", "status"]))).toEqual([2]);
    expect(await ids(table("sales").search("'); --", ["note"]))).toEqual([]);
    expect(
      await table("sales").totals({ by: ["status"], count: true, sum: ["total"], most: ["id"] }),
    ).toEqual([
      { count: 1, most: { id: 2 }, status: "open", sum: { total: 5.5 } },
      { count: 2, most: { id: 3 }, status: "paid", sum: { total: 31 } },
    ]);
    expect(
      await table("sales")
        .where("id", "lt", 3)
        .totals({ average: ["total"] }),
    ).toEqual([{ average: { total: 17.75 } }]);
  });

  test("closest vectors", async () => {
    // Deploying a collection with a vector turned them on.
    await run.started.sql("CREATE TABLE pictures (id serial PRIMARY KEY, looks vector(2))");
    await table("pictures").insert([
      { looks: "[1,0]" },
      { looks: "[0,1]" },
      { looks: "[0.9,0.2]" },
    ]);
    const near = await table("pictures").near("looks", [1, 0]).limit(2).select("id").rows();
    expect(near).toEqual([{ id: 1 }, { id: 3 }]);
    expect(table("pictures").near("id", [1]).rows()).rejects.toThrow("doesn't hold vectors");
  });

  test("holds people to every table's rules, joined ones too", async () => {
    const { api, database, owner } = run.started;
    const mine = { column: "owner", who: "owner" } as const;
    const nobody = { who: "nobody" } as const;
    const open = (name: string, select: any) =>
      api.setDatabaseApiRules(owner.id, database, {
        open: true,
        rules: { delete: nobody, insert: nobody, select, update: nobody },
        table: name,
      });
    await open("sales", { who: "everyone" });
    const ask = () =>
      run
        .as("ada")
        .table<any>("sales" as string)
        .with("customers")
        .order("id")
        .rows();
    expect(ask()).rejects.toThrow("no table called customers");
    await open("customers", mine);
    expect((await ask()).map((sale: any) => sale.customers?.name ?? null)).toEqual([
      "Ada",
      null,
      null,
    ]);
  });

  test("stays live when only a joined row changes", async () => {
    const seen: string[] = [];
    const live = table("sales")
      .where("id", "eq", 1)
      .with("customers")
      .live((rows: any[]) => {
        seen.push(rows[0]?.customers?.name);
      });
    const until = async (name: string) => {
      for (let tries = 0; tries < 100 && seen.at(-1) !== name; tries += 1) await Bun.sleep(50);
      expect(seen.at(-1)).toBe(name);
    };
    await until("Ada");
    await table("customers").where("id", "eq", 1).update({ name: "Ada L" });
    await until("Ada L");
    live.stop();
  });

  test("a table given its rules in a migration can be watched", async () => {
    writeFileSync(
      join(run.app, "multivrs/migrations/99999999999999_todos.sql"),
      `CREATE TABLE todos (id serial PRIMARY KEY, user_id text NOT NULL, title text NOT NULL);
       ALTER TABLE todos ENABLE ROW LEVEL SECURITY;
       CREATE POLICY own ON todos USING (user_id = (SELECT multivrs.user_id()));`,
    );
    expect((await run.cli("migrate")).code).toBe(0);
    const seen: any[][] = [];
    const live = run
      .as("ada")
      .table<any>("todos" as string)
      .live((rows: any[]) => {
        seen.push(rows);
      });
    for (let tries = 0; tries < 100 && !seen.length; tries += 1) await Bun.sleep(50);
    await table("todos").insert([
      { title: "hers", user_id: "ada" },
      { title: "not hers", user_id: "bob" },
    ]);
    for (let tries = 0; tries < 100 && !seen.at(-1)?.length; tries += 1) await Bun.sleep(50);
    expect(seen.at(-1)?.map(({ title }) => title)).toEqual(["hers"]);
    live.stop();
  });

  test("files in and out", async () => {
    const at = (name: string) => join(run.app, name);
    writeFileSync(
      at("in.csv"),
      'name,owner,phone\n"Cy, the ""third""",,"line one\nline two"\nDi,di,""\n',
    );
    expect((await run.cli("import", "customers", at("in.csv"))).out).toBe("Added 2 rows\n");
    expect(await table("customers").where("name", "like", "Cy%").first()).toMatchObject({
      name: 'Cy, the "third"',
      owner: null,
      phone: "line one\nline two",
    });
    expect((await run.cli("export", "customers", at("out.csv"))).out).toContain("Saved 4 rows");
    const lines = readFileSync(at("out.csv"), "utf8");
    expect(lines).toStartWith("id,name,owner,invited_by,phone\n1,Ada L,ada,,\n");
    expect(lines).toContain('"Cy, the ""third""",,,"line one\nline two"');

    // A collection comes from the schema.
    expect((await run.cli("import", "loose", at("in.csv"), "--documents")).err).toContain(
      "no collection called loose",
    );
    run.edit("schema.ts", (text) =>
      text.replace("counters:", "loose: collection({ n: v.integer() }),\n  counters:"),
    );
    expect(await run.cli("deploy")).toMatchObject({ code: 0 });
    const notes = Array.from({ length: 1_050 }, (_, n) => ({ _id: `n${n}`, n }));
    writeFileSync(at("notes.jsonl"), notes.map((one) => JSON.stringify(one)).join("\n"));
    expect(await run.cli("import", "loose", at("notes.jsonl"), "--documents")).toMatchObject({
      err: "",
      out: "Added 1050 documents\n",
    });
    expect((await run.cli("export", "loose", at("notes.json"), "--documents")).out).toContain(
      "Saved 1050 documents",
    );
    const back = JSON.parse(readFileSync(at("notes.json"), "utf8")) as { _id: string; n: number }[];
    expect(new Set(back.map(({ _id }) => _id)).size).toBe(1_050);
    expect((await run.cli("import", "customers", at("notes.jsonl"))).err).toContain(
      "no column called",
    );
  });
});
