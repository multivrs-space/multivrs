import { z } from "zod";

/** What a pass to a project's channels allows, as the dashboard signs it. */
const realtimeClaimsSchema = z.object({
  project: z.uuid(),
  user: z.string().nullable(),
  listen: z.array(z.string()),
  send: z.array(z.string()),
  /** Unix seconds. */
  expires: z.number().int(),
  /** How many connections the project may have open. */
  connections: z.number().int(),
});

export type RealtimeClaims = z.infer<typeof realtimeClaimsSchema>;

const encoder = new TextEncoder();

function fromBase64Url(value: string): Uint8Array {
  const text = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

/** What a pass allows, or null if we didn't sign it or it has run out. */
export async function verifyRealtimeToken(
  token: string,
  secret: string,
  now = Date.now(),
): Promise<RealtimeClaims | null> {
  const [body, signature, ...rest] = token.split(".");
  if (!body || !signature || rest.length) return null;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { hash: "SHA-256", name: "HMAC" },
      false,
      ["verify"],
    );
    const genuine = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(signature),
      encoder.encode(body),
    );
    if (!genuine) return null;
    const claims = realtimeClaimsSchema.parse(
      JSON.parse(new TextDecoder().decode(fromBase64Url(body))),
    );
    return claims.expires * 1000 > now ? claims : null;
  } catch {
    return null;
  }
}

/** Whether a channel is on a list, where `room:*` is all that start `room:`. */
export function allows(list: string[], channel: string): boolean {
  return list.some((entry) =>
    entry.endsWith("*") ? channel.startsWith(entry.slice(0, -1)) : entry === channel,
  );
}
