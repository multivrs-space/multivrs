export interface SendEmailOptions {
  from: string;
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string | string[];
  /** Text, bytes, or a file that's base64 already with `encoding: "base64"`. */
  attachments?: Array<{
    filename: string;
    content: string | Uint8Array | ArrayBuffer;
    encoding?: "base64";
    contentType?: string;
    /** Show a picture in the message itself, as `<img src="cid:logo">`. */
    contentId?: string;
  }>;
  scheduledAt?: string | Date;
  mailboxId?: string;
}

export interface SendEmailResponse {
  id: string;
  status: string;
}

export interface MailClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

function toBase64(content: string | Uint8Array | ArrayBuffer): string {
  const bytes =
    typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
  let text = "";
  // In parts: a large file is more arguments than one call takes.
  for (let at = 0; at < bytes.length; at += 32_768) {
    text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  }
  return btoa(text);
}

export class MultivrsMail {
  private apiKey: string;
  private baseUrl: string;
  private fetchFn: typeof globalThis.fetch;

  constructor(apiKeyOrOptions?: string | MailClientOptions) {
    if (typeof apiKeyOrOptions === "string") {
      this.apiKey = apiKeyOrOptions;
      this.baseUrl =
        (typeof process !== "undefined" && process.env?.MULTIVRS_API_URL) ||
        "https://multivrs.space";
      this.fetchFn = globalThis.fetch;
    } else {
      this.apiKey =
        apiKeyOrOptions?.apiKey ||
        (typeof process !== "undefined" && process.env?.MULTIVRS_API_KEY) ||
        "";
      this.baseUrl = (
        apiKeyOrOptions?.baseUrl ||
        (typeof process !== "undefined" && process.env?.MULTIVRS_API_URL) ||
        "https://multivrs.space"
      ).replace(/\/+$/, "");
      this.fetchFn = apiKeyOrOptions?.fetch || globalThis.fetch;
    }
  }

  emails = {
    send: async (
      payload: SendEmailOptions,
    ): Promise<{ data: SendEmailResponse | null; error: Error | null }> => {
      try {
        if (!this.apiKey) {
          return {
            data: null,
            error: new Error(
              "Missing Multivrs API key. Pass it to new MultivrsMail('mlv_...') or set MULTIVRS_API_KEY in environment variables.",
            ),
          };
        }

        const to = Array.isArray(payload.to) ? payload.to : [payload.to];
        const cc = payload.cc ? (Array.isArray(payload.cc) ? payload.cc : [payload.cc]) : undefined;
        const bcc = payload.bcc
          ? Array.isArray(payload.bcc)
            ? payload.bcc
            : [payload.bcc]
          : undefined;

        const body = {
          from: payload.from,
          to,
          cc,
          bcc,
          subject: payload.subject,
          html: payload.html,
          text: payload.text,
          replyTo: payload.replyTo,
          mailboxId: payload.mailboxId,
          scheduledAt:
            payload.scheduledAt instanceof Date
              ? payload.scheduledAt.toISOString()
              : payload.scheduledAt,
          attachments: payload.attachments?.map(({ content, encoding, ...file }) => ({
            ...file,
            content: encoding === "base64" ? content : toBase64(content),
          })),
        };

        const res = await this.fetchFn(`${this.baseUrl}/api/v1/mail/send`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });

        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
            message?: string;
          };
          const message =
            errData?.error?.message ||
            errData?.message ||
            `Request failed with status ${res.status}`;
          return { data: null, error: new Error(message) };
        }

        const json = (await res.json()) as {
          data?: SendEmailResponse;
          id?: string;
          status?: string;
        };
        const data: SendEmailResponse = json.data ?? {
          id: json.id ?? "",
          status: json.status ?? "queued",
        };
        return { data, error: null };
      } catch (err: unknown) {
        return {
          data: null,
          error: err instanceof Error ? err : new Error(String(err)),
        };
      }
    },
  };
}

/** Resend alias for 1:1 drop-in replacement. */
export const Resend = MultivrsMail;

/** What happened to an email, or one that came in. */
export interface MailEvent {
  /** The same on every try, so you can skip one you already handled. */
  id: string;
  type:
    | "email.sent"
    | "email.delivered"
    | "email.opened"
    | "email.clicked"
    | "email.bounced"
    | "email.complained"
    | "email.failed"
    | "email.received"
    | (string & {});
  timestamp: string;
  data: {
    emailId: string;
    from: string;
    to: string[];
    subject: string;
    /** Why it bounced or failed. */
    reason?: string;
    /** Who it bounced for. */
    recipient?: string;
    /** `Permanent` when the address doesn't work, `Transient` when it may later. */
    kind?: string;
    /** The link that was opened. */
    link?: string;
  };
}

const TOLERANCE_SECONDS = 5 * 60;

/**
 * The event in a webhook request. Throws when it wasn't sent by Multivrs. Give
 * it the request, or its headers and raw body when they've been read already.
 */
export async function verifyWebhook(
  request: Request | { headers: Headers | Record<string, unknown>; body: string },
  { secret }: { secret: string },
): Promise<MailEvent> {
  const { headers } = request;
  const header = (name: string) =>
    String((headers instanceof Headers ? headers.get(name) : headers[name]) ?? "");
  const [id, timestamp] = [header("webhook-id"), header("webhook-timestamp")];
  const body = request instanceof Request ? await request.text() : request.body;
  const encoder = new TextEncoder();
  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) <= TOLERANCE_SECONDS;
  if (!id || !timestamp || !fresh) throw new Error("This webhook isn't from Multivrs, or it's old");
  const key = await crypto.subtle.importKey(
    "raw",
    bytesOf(secret.trim().replace(/^whsec_/, "")),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["verify"],
  );
  for (const one of header("webhook-signature").split(" ")) {
    const [version, signature = ""] = one.split(",");
    const text = encoder.encode(`${id}.${timestamp}.${body}`);
    if (version === "v1" && (await crypto.subtle.verify("HMAC", key, bytesOf(signature), text))) {
      return { ...(JSON.parse(body) as MailEvent), id };
    }
  }
  throw new Error("This webhook isn't from Multivrs");
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  try {
    const text = atob(base64.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(text, (one) => one.charCodeAt(0));
  } catch {
    return new Uint8Array(1);
  }
}
