/** How long things take, from the program's side. Run with MEASURE=1. */
import { afterAll, beforeAll, describe, test } from "bun:test";
import { enabled } from "./env";
import { startFunctions } from "./functions-harness";

const say = (line: string) => process.stdout.write(`${line}\n`);
const at = (sorted: number[], part: number) =>
  (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0).toFixed(1);

async function measure(name: string, times: number, run: (n: number) => Promise<unknown>) {
  await run(-1);
  const took: number[] = [];
  for (let n = 0; n < times; n++) {
    const began = performance.now();
    await run(n);
    took.push(performance.now() - began);
  }
  took.sort((a, b) => a - b);
  say(`${name.padEnd(46)} half under ${at(took, 0.5)} ms, 95% under ${at(took, 0.95)} ms`);
}

async function together(name: string, workers: number, run: (n: number) => Promise<unknown>) {
  let done = 0;
  const end = performance.now() + 3_000;
  await Promise.all(
    Array.from({ length: workers }, async (_, worker) => {
      while (performance.now() < end) {
        await run(worker * 1e6 + done);
        done++;
      }
    }),
  );
  say(`${name.padEnd(46)} ${Math.round(done / 3)} a second, ${workers} at a time`);
}

describe.skipIf(!enabled || !process.env.MEASURE)("speed", () => {
  let project: Awaited<ReturnType<typeof startFunctions>>;
  beforeAll(async () => {
    project = await startFunctions("speed");
  }, 60_000);
  afterAll(() => project?.stop());

  test("as it is", async () => {
    const { api, cli, edit, open, owner, started } = project;
    // Nothing else going on.
    edit("events.ts", () => "export {};\n");
    const alone = await cli("deploy");
    if (alone.code) throw new Error(alone.err);
    // Something to look through: 100,000 messages in 1,000 rooms.
    await started.sql(`INSERT INTO _mv.documents (collection, id, body)
      SELECT 'messages', 'seed' || n, jsonb_build_object('room', 'r' || n % 1000,
        'author', 'a', 'body', 'message ' || n) FROM generate_series(1, 100000) n`);
    await started.sql(
      "INSERT INTO orders (note, amount) SELECT 'n', n FROM generate_series(1, 50000) n",
    );
    await started.sql("ANALYZE");

    await measure("an answer from the service itself", 100, () =>
      fetch(`${started.base}/healthz`).then((one) => one.text()),
    );
    await measure("one trip to the database, nothing more", 100, () => started.sql("SELECT 1"));
    await measure("a function that asks for nothing", 100, () => open.run(api.numbers.nothing));
    await together("functions that ask for nothing", 32, () => open.run(api.numbers.nothing));
    await measure("a row by its id", 100, (n) =>
      owner
        .table("orders")
        .where("id", "eq", n + 2)
        .rows(),
    );
    await measure("100 documents of 100,000, by an index", 100, (n) =>
      open.run(api.messages.list, { room: `r${n + 1}` }),
    );
    await measure("the same question again", 100, () =>
      open.run(api.messages.list, { room: "r1" }),
    );
    await measure("a query that runs another query", 100, (n) =>
      open.run(api.messages.count, { room: `r${n + 1}` }),
    );
    await measure("a mutation that saves a document", 100, (n) =>
      open.run(api.messages.send, { body: "x", room: `w${n}` }),
    );
    let heard = () => {};
    const live = open.query(api.messages.list, { room: "live" }).live(() => heard(), console.error);
    await Bun.sleep(500);
    await measure("from sending to seeing it on another page", 30, async () => {
      const seen = new Promise<void>((resolve) => {
        heard = resolve;
      });
      await Promise.all([open.run(api.messages.send, { body: "x", room: "live" }), seen]);
    });
    live.stop();
    await together("queries", 32, (n) => open.run(api.messages.list, { room: `r${n % 1000}` }));
    await together("mutations", 32, (n) =>
      open.run(api.messages.send, { body: "x", room: `t${n}` }),
    );
    await measure("a deploy, types checked, until it answers", 2, async (n) => {
      edit("numbers.ts", (text) => `${text}\nexport const n${n + 1} = ${n};\n`);
      const { code, err } = await cli("deploy");
      if (code) throw new Error(err);
      await open.run(api.numbers.get, { name: "x" });
    });
  }, 120_000);
});
