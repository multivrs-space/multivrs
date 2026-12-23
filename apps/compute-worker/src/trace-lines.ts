/** How far below an error's first line its stack may start (long messages). */
const MESSAGE_LINES = 20;
/** Runtimes print at most a handful of source lines above the marker. */
const EXCERPT_LINES = 8;

const BLANK = /^\s*$/;
const INDENTED = /^\s+\S/;
/** `    at pay (/app/server.mjs:2:23)`, `\tfrom app.rb:3:in 'pay'`. */
const FRAME = /^\s+(?:at \S|from \S+:\d+|\S+:\d+:in )/;
/** `TypeError: x`, `[app] GET / failed: PaymentError: x`, `error: x`. */
const NAMED = /^error: |(?:^|\s)[\w$.]*(?:Error|Exception)(?: \[\w+\])?:/;
/** Source lines Bun prints first, after anything logged with the error. */
const EXCERPT = /^\s*\d+ \|/;
const EXCERPT_START = /(?:^|\s)\d+ \|/;
const MARKER = /^\s*[\^~]+\s*$/;
/** `/app/server.js:3` (Node) or `app.rb:1:in 'pay': message` (Ruby). */
const LOCATION = /^\S.*:\d+$|^\S+:\d+:in /;
const TRACEBACK = /^Traceback \(most recent call last\):/;
/** A Python logger's own line, printed right above the traceback. */
const LOGGED = /error|exception|critical|fail/i;
const CHAINED = /^(?:During handling of the above|The above exception was)/;
const PANIC = /^(?:panic|fatal error): |^thread '.*panicked at /;
const GOROUTINE = /^goroutine \d+ \[/;
/** Unindented lines that only ever add to the trace above them. */
const TRAILER =
  /^[}\])]+[,;]?$|^(?:Bun|Node\.js) v\d|^note: |^stack backtrace:|^created by |^exit status \d|^\[signal /;

function nextText(lines: readonly string[], from: number): number {
  let index = from;
  while (index < lines.length && BLANK.test(lines[index] ?? "")) index += 1;
  return index;
}

/** The last line of a message whose stack starts below it. */
function messageEnd(lines: readonly string[], start: number): number {
  const limit = Math.min(lines.length, start + MESSAGE_LINES);
  for (let index = start + 1; index < limit; index += 1) {
    const line = lines[index] ?? "";
    if (FRAME.test(line)) return index - 1;
    if (NAMED.test(line) || EXCERPT.test(line) || TRACEBACK.test(line)) break;
  }
  return start;
}

/** The marker under a source excerpt that starts here, or -1. */
function markerBelow(lines: readonly string[], start: number): number {
  const line = lines[start] ?? "";
  const excerpt = EXCERPT_START.test(line);
  if (!excerpt && !LOCATION.test(line)) return -1;
  const limit = Math.min(lines.length, start + EXCERPT_LINES);
  for (let index = start + 1; index < limit; index += 1) {
    const below = lines[index] ?? "";
    if (MARKER.test(below)) return index;
    if (excerpt ? !EXCERPT.test(below) : !BLANK.test(below) && index > start + 2) return -1;
  }
  return -1;
}

/** From `Traceback …` to the line naming the exception. */
function tracebackEnd(lines: readonly string[], start: number): number {
  let index = start + 1;
  while (index < lines.length && /^\s/.test(lines[index] ?? "")) index += 1;
  return Math.min(index, lines.length - 1);
}

/** The line where a trace starting at `start` has named its error, or -1. */
function headEnd(lines: readonly string[], start: number): number {
  const line = lines[start] ?? "";
  const below = lines[start + 1] ?? "";
  if (TRACEBACK.test(line)) return tracebackEnd(lines, start);
  if (LOGGED.test(line) && TRACEBACK.test(below)) return tracebackEnd(lines, start + 1);
  const marker = markerBelow(lines, start);
  if (marker !== -1) {
    const named = nextText(lines, marker + 1);
    const inside = named < lines.length && !INDENTED.test(lines[named] ?? "");
    return inside ? messageEnd(lines, named) : marker;
  }
  if (FRAME.test(line) || FRAME.test(below)) return start;
  if (PANIC.test(line)) return line.endsWith(":") ? Math.min(start + 1, lines.length - 1) : start;
  if (!NAMED.test(line)) return -1;
  const end = messageEnd(lines, start);
  return end > start || INDENTED.test(below) ? end : -1;
}

function continues(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (EXCERPT.test(line)) return false; // the next error's excerpt
  if (INDENTED.test(line) || TRAILER.test(line) || GOROUTINE.test(line)) return true;
  // Go names the function on one line and its file, tabbed, on the next.
  return /\)$/.test(line) && /^\t\S+\.(?:go|s):\d+/.test(lines[index + 1] ?? "");
}

/** The last line of the trace that starts here, or -1 when none does. */
export function traceEnd(lines: readonly string[], start: number): number {
  let end = headEnd(lines, start);
  if (end === -1) return -1;
  for (let next = nextText(lines, end + 1); next < lines.length; next = nextText(lines, end + 1)) {
    if (continues(lines, next)) {
      end = next;
      continue;
    }
    const chained = nextText(lines, next + 1);
    if (!CHAINED.test(lines[next] ?? "") || !TRACEBACK.test(lines[chained] ?? "")) break;
    end = tracebackEnd(lines, chained);
  }
  return end;
}

/** Whether output that stops here may have been read halfway through a trace. */
export function mayContinue(lines: readonly string[]): boolean {
  if (LOGGED.test(lines.at(-1) ?? "")) return true;
  if (lines.slice(-2).some((line) => INDENTED.test(line))) return true;
  if (lines.slice(-4).some((line) => LOCATION.test(line))) return true;
  return lines
    .slice(-MESSAGE_LINES)
    .some(
      (line) =>
        NAMED.test(line) ||
        EXCERPT_START.test(line) ||
        TRACEBACK.test(line) ||
        CHAINED.test(line) ||
        PANIC.test(line),
    );
}
