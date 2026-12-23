/** Source lines printed before an error: `12 | code`, `/app/server.js:3`. */
const SOURCE_FIRST = /(?:^|\s)\d+ \| |^\S.*:\d+$/;
const MARKER = /^\s*[\^~]+\s*$/;
const TRACEBACK = /^Traceback \(most recent call last\):/;

/**
 * The line of a logged error that says what went wrong. An error is stored
 * with its whole trace, and runtimes put its name in different places: first,
 * under a source excerpt, or last. A message of one line is its own headline.
 */
export function errorHeadline(message: string): string {
  const lines = message.trim().split(/\r?\n/);
  const first = lines[0] ?? "";
  if (lines.length === 1) return first;

  // Python: the last traceback's first unindented line ("…" marks a cut).
  const traceback = lines.map((line) => TRACEBACK.test(line)).lastIndexOf(true);
  if (traceback !== -1) {
    const named = lines
      .slice(traceback + 1)
      .find((line) => /^[^\s…]/.test(line));
    if (named) return named.trim();
  }

  // Bun and Node: the line below the marker under the source.
  if (SOURCE_FIRST.test(first)) {
    const marker = lines.findIndex((line) => MARKER.test(line));
    const named =
      marker === -1 ? undefined : lines.slice(marker + 1).find((l) => l.trim());
    if (named) return named.trim();
  }

  // "Error:" alone says nothing: the message is on the next line.
  if (first.trimEnd().endsWith(":")) {
    const next = lines.slice(1).find((line) => line.trim());
    if (next && !/^\s+at /.test(next)) return `${first.trim()} ${next.trim()}`;
  }
  return first.trim();
}
