// Bot protection, for apps that turn it on: before a step that sends an email
// or makes an account, the browser finds a number by trying them. Nobody has
// to click anything, and nothing about them is sent anywhere.

export interface Challenge {
  salt: string;
  /** The SHA-256, in hex, of the salt followed by the number. */
  target: string;
  /** The number is below this. */
  numbers: number;
  signature: string;
}

/** Find the number. Takes a moment; the page stays usable meanwhile. */
export async function solveChallenge(challenge: Challenge): Promise<string> {
  const { salt, target, numbers, signature } = challenge;
  const encoder = new TextEncoder();
  const wanted = target.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? [];
  const together = 1000;
  for (let from = 0; from < numbers; from += together) {
    const hashes = await Promise.all(
      Array.from({ length: Math.min(together, numbers - from) }, (_, at) =>
        crypto.subtle.digest("SHA-256", encoder.encode(`${salt}${from + at}`)),
      ),
    );
    const at = hashes.findIndex((hash) => {
      const bytes = new Uint8Array(hash);
      return wanted.every((byte, index) => bytes[index] === byte);
    });
    if (at >= 0) return JSON.stringify({ salt, number: from + at, signature });
  }
  throw new Error("Multivrs Auth: the challenge has no answer.");
}
