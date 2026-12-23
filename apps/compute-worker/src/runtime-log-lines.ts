import { mayContinue, traceEnd } from "./trace-lines";

export type RuntimeLogLine = { level: "info" | "error"; message: string };

/** The most one entry may hold; the control plane refuses anything longer. */
const MAX_MESSAGE = 16_000;
/** One line of a trace. Bundled code puts whole files on one excerpt line. */
const MAX_TRACE_LINE = 1_500;
/** Only this much of a line is read to tell what it is. */
const MATCHED = 500;
const MAX_ENTRIES = 200;
/** Entries wait in storage, which refuses values over 2 MB. */
const MAX_PENDING = 500_000;
/** A trace still being written is waited for this long, this many times. */
const SETTLE_MS = 250;
const SETTLE_READS = 4;
const MAX_SETTLE = 524_288;

/** One entry per line of ordinary output. */
export function toLogLines(value: string, level: RuntimeLogLine["level"]): RuntimeLogLine[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((message) => ({ level, message: message.slice(0, MAX_MESSAGE) }));
}

/** One entry per line of error output, and one for each error with its whole trace. */
export function toErrorEntries(value: string): RuntimeLogLine[] {
  const lines = value.split(/\r?\n/).map(pullLeft);
  const matched = lines.map((line) => line.slice(0, MATCHED));
  const entries: RuntimeLogLine[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim();
    if (!line) continue;
    const end = traceEnd(matched, index);
    if (end <= index) {
      entries.push({ level: "error", message: line.slice(0, MAX_MESSAGE) });
      continue;
    }
    const trace = lines
      .slice(index, end + 1)
      .map(shorten)
      .join("\n")
      .trim();
    entries.push({ level: "error", message: keepEnds(trace) });
    index = end;
  }
  return entries;
}

/**
 * Read error output, and if it stops where a trace may still be being written,
 * read on until it goes quiet: about a second at most. Nothing is kept for a
 * later read, which only comes with the app's next visitor.
 */
export async function readWholeTraces(
  read: () => Promise<string>,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<string> {
  let output = await read();
  for (let reads = 0; reads < SETTLE_READS; reads += 1) {
    if (!output || output.length >= MAX_SETTLE || !stopsInTrace(output)) break;
    await pause(SETTLE_MS);
    // The app may stop while we wait: keep what was already read.
    const more = await read().catch(() => "");
    if (!more) break;
    output += more;
  }
  return output;
}

/** The newest entries that fit in one delivery. */
export function newestEntries(entries: readonly RuntimeLogLine[]): RuntimeLogLine[] {
  let first = entries.length;
  let size = 0;
  while (first > 0 && entries.length - first < MAX_ENTRIES) {
    size += entries[first - 1]?.message.length ?? 0;
    if (size > MAX_PENDING) break;
    first -= 1;
  }
  return entries.slice(first);
}

function stopsInTrace(output: string): boolean {
  if (!output.endsWith("\n")) return true;
  return mayContinue(
    output
      .slice(-64_000)
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => pullLeft(line).slice(0, MATCHED)),
  );
}

/** The marker under bundled code can sit thousands of spaces in: bring it into view. */
function pullLeft(line: string): string {
  return line.length > MATCHED ? line.replace(/^\s{100,}/, "  ") : line;
}

/** Node names the error at the top of a trace and Python at the bottom: keep both. */
function keepEnds(trace: string): string {
  if (trace.length <= MAX_MESSAGE) return trace;
  const bottom = trace.slice(-4_000);
  const top = trace.slice(0, MAX_MESSAGE - 4_000 - 2);
  return `${top.slice(0, top.lastIndexOf("\n"))}\n…${bottom.slice(bottom.indexOf("\n"))}`;
}

function shorten(line: string): string {
  return line.length > MAX_TRACE_LINE ? `${line.slice(0, MAX_TRACE_LINE)}…` : line;
}
