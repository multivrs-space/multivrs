import "server-only";
import { createHmac } from "node:crypto";

function masterKey() {
  const key =
    process.env.MAIL_WEBHOOK_MASTER_KEY ?? process.env.MAIL_WORKER_SECRET;
  if (!key) throw new Error("MAIL_WEBHOOK_MASTER_KEY is required");
  return key;
}

const keyFor = (endpointId: string) =>
  createHmac("sha256", masterKey()).update(endpointId).digest();

/** The signing secret, as Standard Webhooks writes one. */
export const mailWebhookSecret = (endpointId: string) =>
  `whsec_${keyFor(endpointId).toString("base64")}`;

/**
 * The headers that prove a webhook came from us. Standard Webhooks, the same
 * as Auth's; and the ones from before that, for endpoints that check those.
 */
export function mailWebhookHeaders(
  endpointId: string,
  eventId: string,
  timestamp: string,
  body: string,
) {
  const key = keyFor(endpointId);
  return {
    "webhook-id": eventId,
    "webhook-signature": `v1,${createHmac("sha256", key)
      .update(`${eventId}.${timestamp}.${body}`)
      .digest("base64")}`,
    "webhook-timestamp": timestamp,
    "x-multivrs-event": eventId,
    "x-multivrs-signature": createHmac(
      "sha256",
      `whsec_${key.toString("base64url")}`,
    )
      .update(`${timestamp}.${body}`)
      .digest("hex"),
    "x-multivrs-timestamp": timestamp,
  };
}
