/** The most bytes that fit one encoded word, 75 characters long at most. */
const WORD_BYTES = 45;

/** "=?UTF-8?B?…?=", in pieces that never split a character. */
function encoded(name: string): string {
  const words: string[] = [];
  let word = "";
  for (const character of name) {
    if (Buffer.byteLength(word + character) > WORD_BYTES) {
      words.push(word);
      word = "";
    }
    word += character;
  }
  words.push(word);
  return words
    .map((part) => `=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`)
    .join(" ");
}

/**
 * A name and address as mail headers write them: quoted, so a comma doesn't
 * start another address, and encoded when it isn't plain ASCII.
 */
export function formatAddress(
  name: string | null | undefined,
  address: string,
): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they can't be in a header
  const clean = name?.replace(/[\x00-\x1f\x7f\s]+/g, " ").trim();
  if (!clean) return address;
  const written = /^[\x20-\x7e]+$/.test(clean)
    ? `"${clean.replace(/["\\]/g, "\\$&")}"`
    : encoded(clean);
  return `${written} <${address}>`;
}
