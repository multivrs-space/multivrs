/** Lets a browser finish the one upload it was allowed to start. */

const encoder = new TextEncoder();

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const fromBase64Url = (text: string) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (one) => one.charCodeAt(0));

const signingKey = (secret: string) =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode(`upload-ticket:${secret}`),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign", "verify"],
  );

export async function createTicket(
  pathname: string,
  seconds: number,
  secret: string,
): Promise<string> {
  const body = toBase64Url(
    encoder.encode(JSON.stringify({ expires: Date.now() + seconds * 1000, pathname })),
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(secret),
    encoder.encode(body),
  );
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/** The path a ticket is for, or null if it isn't ours or ran out. */
export async function ticketAllows(ticket: string, secret: string): Promise<string | null> {
  const [body = "", signature = ""] = ticket.split(".");
  try {
    const genuine = await crypto.subtle.verify(
      "HMAC",
      await signingKey(secret),
      fromBase64Url(signature),
      encoder.encode(body),
    );
    if (!genuine) return null;
    const { expires, pathname } = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as {
      expires: number;
      pathname: string;
    };
    return expires > Date.now() ? pathname : null;
  } catch {
    return null;
  }
}
