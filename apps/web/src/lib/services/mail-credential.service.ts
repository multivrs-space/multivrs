import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { z } from "zod";
import { mailWebhookSecret } from "@/lib/mail/mail-webhook-secret";
import { assertPublicWebhookUrl } from "@/lib/mail/webhook-url";
import { prisma } from "@/lib/prisma";
import type {
  createMailCredentialSchema,
  createMailWebhookSchema,
} from "@/lib/schemas/mail-resource.schemas";
import { mailAccount } from "@/lib/services/mail-access.service";

function secret(prefix: string) {
  const value = `${prefix}${randomBytes(32).toString("base64url")}`;
  return { value, hash: createHash("sha256").update(value).digest("hex") };
}

/** Keys and webhooks act as the whole account, so they need an admin. */
export async function createCredential(
  actorId: string,
  credentialInput: Omit<z.infer<typeof createMailCredentialSchema>, "connect">,
) {
  const { account: _, ...input } = credentialInput;
  const { ownerId: userId } = await mailAccount(
    actorId,
    credentialInput,
    "delete",
  );
  const prefix = input.kind === "smtp" ? "mlv_smtp_" : `mlv_${input.mode}_`;
  const generated = secret(prefix);
  const credential = await prisma.mailCredential.create({
    data: {
      ...input,
      userId,
      prefix,
      secretHash: generated.hash,
      secretHint: `${generated.value.slice(0, 12)}…${generated.value.slice(-4)}`,
      ipRestrictions: [],
    },
  });
  return {
    credential: {
      id: credential.id,
      kind: credential.kind,
      mode: credential.mode,
      name: credential.name,
      secretHint: credential.secretHint,
      createdAt: credential.createdAt,
    },
    secret: generated.value,
    connection:
      input.kind === "smtp"
        ? {
            host: process.env.MULTIVRS_SMTP_HOST ?? "smtp.multivrs.space",
            port: 587,
            tls: true,
            username: `mlv_${credential.id}`,
          }
        : undefined,
  };
}

export async function createWebhook(
  actorId: string,
  webhookInput: z.infer<typeof createMailWebhookSchema>,
) {
  const { account: _, ...input } = webhookInput;
  const { ownerId: userId } = await mailAccount(
    actorId,
    webhookInput,
    "delete",
  );
  await assertPublicWebhookUrl(input.url);
  const id = randomUUID();
  const value = mailWebhookSecret(id);
  const endpoint = await prisma.mailWebhookEndpoint.create({
    data: {
      ...input,
      id,
      userId,
      secretHash: createHash("sha256").update(value).digest("hex"),
      secretHint: `${value.slice(0, 10)}…${value.slice(-4)}`,
    },
  });
  return {
    endpoint: {
      id: endpoint.id,
      url: endpoint.url,
      events: endpoint.events,
      enabled: endpoint.enabled,
      secretHint: endpoint.secretHint,
      createdAt: endpoint.createdAt,
    },
    secret: value,
  };
}

export async function deleteCredential(actorId: string, credentialId: string) {
  const credential = await prisma.mailCredential.findUnique({
    where: { id: credentialId },
  });
  if (!credential) return;
  await mailAccount(actorId, { projectId: credential.projectId }, "delete");
  return prisma.mailCredential.delete({
    where: { id: credentialId },
  });
}

export async function deleteWebhook(actorId: string, webhookId: string) {
  const endpoint = await prisma.mailWebhookEndpoint.findUnique({
    where: { id: webhookId },
  });
  if (!endpoint) return;
  await mailAccount(actorId, { projectId: endpoint.projectId }, "delete");
  return prisma.mailWebhookEndpoint.delete({
    where: { id: webhookId },
  });
}
