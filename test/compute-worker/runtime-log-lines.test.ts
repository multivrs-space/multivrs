import { describe, expect, test } from "bun:test";
import {
  newestEntries,
  readWholeTraces,
  toErrorEntries,
  toLogLines,
} from "../../apps/compute-worker/src/runtime-log-lines";
import { errorHeadline } from "../../apps/web/src/features/dashboard/lib/error-headline";
import { groupIssues } from "../../apps/web/src/features/dashboard/lib/error-issues";

// Each printed by the real runtime, with paths shortened.
const NODE = `[app] GET /api/pay failed: PaymentError: Card was declined
    at pay (file:///runtime/app/a.mjs:2:23)
    at async run (node:internal/modules/run_main:101:5) {
  code: 'EDECLINED',
  [cause]: Error: gateway
      at call (file:///runtime/app/a.mjs:9:1)
}`;
const NODE_CRASH = `file:///runtime/app/a.mjs:2
function pay(){ throw new PaymentError("Card was declined") }
                      ^

PaymentError: Card was declined
    at pay (file:///runtime/app/a.mjs:2:23) {
  code: 'EDECLINED'
}

Node.js v25.2.0`;
const BUN = `[app] GET /api/pay failed:  9 | class PaymentError extends Error {}
10 | function pay(){ throw new PaymentError("Card was declined") }
                          ^
PaymentError: Card was declined
 errno: 0,
  code: "EDECLINED"

      at pay (/runtime/app/a.mjs:10:23)
      at native:11:43

Bun v1.3.5 (Linux x64 baseline)`;
const PYTHON = `ERROR:root:Exception on / [GET]
Traceback (most recent call last):
  File "/runtime/app/a.py", line 5, in <module>
    try: f()
         ~^^
ValueError: bad thing

The above exception was the direct cause of the following exception:

Traceback (most recent call last):
  File "/runtime/app/a.py", line 6, in <module>
    except ValueError as e: raise KeyError("k") from e
KeyError: 'k'`;
const RUBY = `a.rb:1:in 'Object#f': bad thing (ArgumentError)

def f; raise ArgumentError, "bad thing"; end
             ^^^^^^^^^^^^^^^^^^^^^^^^^^
\tfrom a.rb:3:in '<main>'`;
const GO = `panic: assignment to entry in nil map

goroutine 1 [running]:
main.f(...)
\t/runtime/app/a.go:2
main.main()
\t/runtime/app/a.go:3 +0x45
exit status 2`;

const TRACES: [string, string, string][] = [
  ["Node", NODE, "[app] GET /api/pay failed: PaymentError: Card was declined"],
  ["Node crash", NODE_CRASH, "PaymentError: Card was declined"],
  ["Bun", BUN, "PaymentError: Card was declined"],
  ["Python", PYTHON, "KeyError: 'k'"],
  ["Ruby", RUBY, "a.rb:1:in 'Object#f': bad thing (ArgumentError)"],
  ["Go", GO, "panic: assignment to entry in nil map"],
];
const messages = (output: string) => toErrorEntries(output).map((entry) => entry.message);
const noPause = async () => {};

describe("error output", () => {
  for (const [name, trace, headline] of TRACES) {
    test(`${name}: an error and its trace are one entry`, () => {
      expect(messages(`listening\n${trace}\nafter\n`)).toEqual(["listening", trace, "after"]);
      expect(errorHeadline(trace)).toBe(headline);
    });
  }

  test("errors one after another stay apart", () => {
    const all = TRACES.map(([, trace]) => trace);
    expect(messages(all.join("\n"))).toEqual(all);
    expect(messages(`${BUN}\n\n${BUN}\n`)).toEqual([BUN, BUN]);
  });

  test("a message of several lines keeps its trace", () => {
    const trace = "PrismaError: \nInvalid call:\n\nNo such table.\n    at q (/a.js:1:2)";
    expect(messages(trace)).toEqual([trace]);
    expect(errorHeadline(trace)).toBe("PrismaError: Invalid call:");
  });

  test("ordinary lines stay one entry each", () => {
    const lines = [
      "Warning: slow query",
      "Error: could not reach the cache",
      "retrying in 5 s",
      "at capacity, try later",
      "queue 12 | 3 waiting",
      "Payment failed: 3 retries",
    ];
    expect(messages(lines.join("\n"))).toEqual(lines);
    expect(toLogLines("one\r\n\n  two \n", "info")).toEqual([
      { level: "info", message: "one" },
      { level: "info", message: "two" },
    ]);
  });

  test("the rest of a trace whose start was lost is one entry", () => {
    const rest = "at a (/a.js:1:2)\n    at b (/a.js:2:2)\n    at c (/a.js:3:2)";
    expect(messages(`    ${rest}\nnext`)).toEqual([rest, "next"]);
  });

  test("bundled code on one line doesn't push the error out", () => {
    const code = "x".repeat(100_000);
    const trace = `7 | ${code}\n8 | ${code}\n${" ".repeat(90_000)}^\nTypeError: x is undefined\n      at f (/a.js:8:90000)`;
    const [entry, ...others] = messages(trace);
    expect(others).toEqual([]);
    expect(entry?.length).toBeLessThan(4_000);
    expect(errorHeadline(entry ?? "")).toBe("TypeError: x is undefined");
    expect(entry).toEndWith("at f (/a.js:8:90000)");
  });

  test("a very long trace fits, with its error, wherever that is", () => {
    const python = `Traceback (most recent call last):\n${'  File "/a.py", line 1, in f\n'.repeat(2_000)}ValueError: deep`;
    const [entry, ...others] = messages(python);
    expect(others).toEqual([]);
    expect(entry?.length).toBeLessThanOrEqual(16_000);
    expect(errorHeadline(entry ?? "")).toBe("ValueError: deep");
  });
});

describe("a trace split across reads", () => {
  const reader = (chunks: string[]) => {
    let reads = 0;
    return { read: async () => chunks[reads++] ?? "", count: () => reads };
  };

  test("is one entry wherever it is cut", async () => {
    for (const [name, trace] of TRACES) {
      const output = `listening\n${trace}\n`;
      // After the first line, at every character: mid-line or between lines.
      for (let cut = output.indexOf("\n", 10) + 1; cut < output.length; cut += 1) {
        const { read } = reader([output.slice(0, cut), output.slice(cut)]);
        expect(messages(await readWholeTraces(read, noPause)), `${name} at ${cut}`).toEqual([
          "listening",
          trace,
        ]);
      }
    }
  });

  test("ordinary output isn't waited on", async () => {
    let waits = 0;
    const { read, count } = reader(["listening\nready\n", "later\n"]);
    const output = await readWholeTraces(read, async () => {
      waits += 1;
    });
    expect([output, count(), waits]).toEqual(["listening\nready\n", 1, 0]);
  });

  test("an app that never stops erroring is read a few times only", async () => {
    let waited = 0;
    let reads = 0;
    await readWholeTraces(
      async () => {
        reads += 1;
        return `${NODE}\n`;
      },
      async (ms) => {
        waited += ms;
      },
    );
    expect(reads).toBe(5);
    expect(waited).toBeLessThanOrEqual(1_000);
  });

  test("what was read is kept when the app stops meanwhile", async () => {
    let reads = 0;
    const output = await readWholeTraces(async () => {
      reads += 1;
      if (reads > 1) throw new Error("stopped");
      return `${NODE}\n`;
    }, noPause);
    expect(messages(output)).toEqual([NODE]);
  });
});

test("waiting entries are bounded in number and size, newest kept", () => {
  const entry = (message: string) => ({ level: "error" as const, message });
  const many = Array.from({ length: 500 }, (_, index) => entry(String(index)));
  expect(newestEntries(many)).toEqual(many.slice(-200));
  const large = Array.from({ length: 200 }, () => entry("x".repeat(16_000)));
  expect(newestEntries(large)).toHaveLength(31);
});

test("old rows, a line each, and new entries of one error are one issue", () => {
  const event = (id: string, message: string) => ({
    id,
    message,
    at: "2026-12-22T10:00:00.000Z",
    projectId: "p",
    deploymentId: "d",
  });
  const issues = groupIssues([
    event("old", "PaymentError: Card was declined"),
    event("bun", BUN),
    event("node", NODE_CRASH),
  ]);
  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatchObject({ count: 3, type: "PaymentError", title: "Card was declined" });
});
