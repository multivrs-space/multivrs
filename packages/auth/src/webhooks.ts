// Webhooks from Multivrs Auth, checked before you trust them.
//
//   export async function POST(request: Request) {
//     const event = await verifyWebhook(request, {
//       secret: process.env.MULTIVRS_AUTH_WEBHOOK_SECRET!,
//     });
//     if (event.type === "user.created") await save(event.data);
//     return new Response(null, { status: 204 });
//   }
//
// Signatures follow Standard Webhooks (standardwebhooks.com), so any library
// for it works in other languages.

import type { Organization, User } from "./client";
import { AuthError } from "./errors";

export interface WebhookSession {
  id: string;
  user_id: string;
  ip: string | null;
  user_agent: string | null;
  /** Which of your people it really is, when they're signed in as the user. */
  actor?: string | null;
  created_at: string;
  ended_at: string | null;
}

/** A user as webhooks send one, private metadata included. */
export type WebhookUser = Omit<User, "last_active_at" | "last_sign_in_at">;

/** An organization as webhooks send one, private metadata included. */
export type WebhookOrganization = Omit<Organization, "members">;

export interface WebhookOrganizationMember {
  organization_id: string;
  user_id: string;
  role: string;
}

interface Sent<Type extends string, Data> {
  /** The same on every try, so you can skip one you already handled. */
  id: string;
  type: Type;
  /** When it happened. */
  timestamp: string;
  data: Data;
}

export type WebhookEvent =
  | Sent<"user.created" | "user.updated", WebhookUser>
  | Sent<"user.deleted", { id: string; email: string | null; deleted: true }>
  /** A guest signed in to an account they already had: move what they made to it. */
  | Sent<"user.guest_joined", { guest_id: string; user_id: string }>
  | Sent<"session.created" | "session.ended", WebhookSession>
  | Sent<"organization.created" | "organization.updated", WebhookOrganization>
  | Sent<"organization.deleted", { id: string; slug: string; deleted: true }>
  | Sent<
      "organization.member_added" | "organization.member_updated" | "organization.member_removed",
      WebhookOrganizationMember
    >
  | Sent<"test", { message: string }>;

interface Asking {
  /** `password`, `email_code`, `google` and so on. */
  method: string;
  email: string | null;
  ip: string | null;
  user_agent: string | null;
  /** From the Test button in your dashboard: nobody is really signing in. */
  test?: true;
}

/** What Auth asks your server before it lets someone in. Answer within 5 seconds. */
export type HookRequest =
  | Sent<"before.sign_up", Asking & { name: string | null; username?: string | null }>
  | Sent<"before.sign_in", Asking & { user: User }>;

/** Your answer, as JSON. */
export interface HookAnswer {
  allow: boolean;
  /** When you say no: what to tell them. */
  message?: string;
  /** For `before.sign_up`: what the new account starts with. */
  user?: Partial<Pick<User, "name" | "public_metadata" | "private_metadata" | "unsafe_metadata">>;
}

/** One line of your app's activity log, as log export sends it. */
export interface LogEntry {
  /** Goes up with each one, so you can skip those you already have. */
  id: number;
  action: string;
  user_id: string | null;
  ip: string | null;
  user_agent: string | null;
  data: Record<string, unknown>;
  at: string;
}

type Signed = Request | { headers: Headers | Record<string, unknown>; body: string };

/** A signed request older than this could be someone replaying it. */
const TOLERANCE_SECONDS = 5 * 60;

function refuse(message: string): never {
  throw new AuthError("invalid_webhook", message, 400);
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  try {
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/**
 * The event in a webhook request, or an AuthError ("invalid_webhook") when it
 * wasn't sent by Multivrs. Takes the request itself, or its headers with the
 * raw body for frameworks that have already read it.
 */
export async function verifyWebhook(
  request: Signed,
  options: { secret: string },
): Promise<WebhookEvent> {
  const { id, body } = await checked(request, options);
  return { ...(JSON.parse(body) as Omit<WebhookEvent, "id">), id } as WebhookEvent;
}

/**
 * What Auth is asking, checked, before someone signs up or in:
 *
 *   export async function POST(request: Request) {
 *     const asked = await verifyHook(request, { secret: process.env.SIGN_UP_HOOK_SECRET! });
 *     const allow = asked.data.email?.endsWith("@acme.com") ?? false;
 *     const answer: HookAnswer = { allow, message: "Use your Acme address." };
 *     return Response.json(answer);
 *   }
 */
export async function verifyHook(
  request: Signed,
  options: { secret: string },
): Promise<HookRequest> {
  const { id, body } = await checked(request, options);
  return { ...(JSON.parse(body) as Omit<HookRequest, "id">), id } as HookRequest;
}

/** Log entries that log export sent, oldest first, checked. */
export async function verifyLogs(
  request: Signed,
  options: { secret: string },
): Promise<LogEntry[]> {
  const { body } = await checked(request, options);
  return JSON.parse(body) as LogEntry[];
}

async function checked(
  request: Signed,
  options: { secret: string },
): Promise<{ id: string; body: string }> {
  const secret = options.secret?.trim();
  if (!secret) {
    throw new AuthError("config", "A signed request needs its signing secret (whsec_…)");
  }
  const { headers } = request;
  const header = (name: string): string => {
    const value =
      headers instanceof Headers ? headers.get(name) : (headers as Record<string, unknown>)[name];
    return typeof value === "string" ? value : "";
  };
  const id = header("webhook-id");
  const timestamp = header("webhook-timestamp");
  const signatures = header("webhook-signature");
  if (!id || !timestamp || !signatures) refuse("This request isn't a signed webhook");
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(age <= TOLERANCE_SECONDS))
    refuse("This webhook is too old, or this server's clock is wrong");

  const body = typeof request.body === "string" ? request.body : await (request as Request).text();
  const raw = decode(secret.replace(/^whsec_/, ""));
  if (!raw.length) throw new AuthError("config", "The webhook's signing secret isn't valid");
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
    "verify",
  ]);
  const signed = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
  // Several while a secret is being replaced; any one will do.
  for (const entry of signatures.split(" ")) {
    const [version, signature] = entry.split(",");
    if (version !== "v1" || !signature) continue;
    // The platform compares in constant time.
    if (await crypto.subtle.verify("HMAC", key, decode(signature), signed)) {
      return { id, body };
    }
  }
  return refuse("The webhook's signature doesn't match its secret");
}
