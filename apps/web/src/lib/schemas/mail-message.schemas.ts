import { z } from "zod";

export const mailAddressSchema = z
  .email()
  .transform((value) => value.trim().toLowerCase());

export const composeMailBaseSchema = z.object({
  mailboxId: z.uuid(),
  fromName: z.string().trim().max(255).optional(),
  to: z.array(mailAddressSchema).min(1).max(100),
  cc: z.array(mailAddressSchema).max(100).default([]),
  bcc: z.array(mailAddressSchema).max(100).default([]),
  subject: z.string().trim().min(1).max(998),
  text: z.string().max(2_000_000).optional(),
  html: z.string().max(2_000_000).optional(),
  replyTo: mailAddressSchema.optional(),
  replyToMessageId: z.uuid().optional(),
  /** Forwards this message as it was, under the body above. */
  forwardMessageId: z.uuid().optional(),
  scheduledAt: z.iso.datetime().optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string().trim().min(1).max(255),
        contentType: z.string().trim().min(1).max(255),
        contentBase64: z.base64().max(7_000_000),
        size: z
          .number()
          .int()
          .positive()
          .max(5 * 1024 * 1024),
        /** A picture the message shows itself, as `cid:<contentId>`. */
        contentId: z
          .string()
          .regex(/^[^\s<>]{1,500}$/)
          .optional(),
      }),
    )
    .max(5)
    .default([]),
});

export const composeMailSchema = composeMailBaseSchema
  .refine((value) => value.text || value.html || value.forwardMessageId, {
    message: "An email body is required",
  })
  .refine(
    (value) => value.to.length + value.cc.length + value.bcc.length <= 50,
    {
      message: "An email cannot have more than 50 total recipients",
      path: ["to"],
    },
  )
  .refine(
    (value) =>
      value.attachments.reduce((total, item) => total + item.size, 0) <=
      10 * 1024 * 1024,
    {
      message: "Attachments cannot exceed 10 MB in total",
      path: ["attachments"],
    },
  );

/** `ada@example.com` or `Ada <ada@example.com>`. */
const personSchema = z
  .string()
  .max(500)
  .transform((value) => /<([^<>]+)>\s*$/.exec(value)?.[1] ?? value)
  .pipe(mailAddressSchema);
const peopleSchema = z.union([
  personSchema.transform((one) => [one]),
  z.array(personSchema).max(100),
]);

/** As the packages send it, or already in the form it's kept in. */
const apiAttachmentSchema = z
  .object({
    filename: z.string(),
    content: z.string().optional(),
    contentBase64: z.string().optional(),
    contentType: z.string().nullish(),
    contentId: z.string().nullish(),
  })
  .transform(({ content, contentBase64, contentId, contentType, filename }) => {
    const base64 = contentBase64 ?? content ?? "";
    return {
      filename,
      contentBase64: base64,
      contentType: contentType || "application/octet-stream",
      size: Buffer.from(base64, "base64").length,
      ...(contentId ? { contentId } : {}),
    };
  });

export const apiSendMailSchema = composeMailBaseSchema
  .omit({ mailboxId: true })
  .extend({
    to: peopleSchema.pipe(z.array(z.string()).min(1)),
    cc: peopleSchema.default([]),
    bcc: peopleSchema.default([]),
    replyTo: peopleSchema
      .pipe(z.array(z.string()).max(1, "Give one address for replies"))
      .transform(([one]) => one)
      .optional(),
    scheduledAt: z.iso
      .datetime({ offset: true })
      .transform((when) => new Date(when).toISOString())
      .optional(),
    attachments: z
      .array(apiAttachmentSchema)
      .pipe(composeMailBaseSchema.shape.attachments.unwrap())
      .default([]),
    mailboxId: z.uuid().optional(),
    from: z.string().trim().min(1).max(500).optional(),
    fromName: z.string().trim().max(255).optional(),
  })
  .refine((value) => value.text || value.html, {
    message: "An email body is required",
  })
  .refine(
    (value) => value.to.length + value.cc.length + value.bcc.length <= 50,
    {
      message: "An email cannot have more than 50 total recipients",
      path: ["to"],
    },
  )
  .refine(
    (value) =>
      value.attachments.reduce((total, item) => total + item.size, 0) <=
      10 * 1024 * 1024,
    {
      message: "Attachments cannot exceed 10 MB in total",
      path: ["attachments"],
    },
  );

export const mailMessageActionSchema = z.object({
  action: z.enum([
    "archive",
    "inbox",
    "read",
    "unread",
    "star",
    "unstar",
    "spam",
    "trash",
    "restore",
  ]),
});

export const inboundAttachmentSchema = z.object({
  filename: z.string().max(500),
  contentType: z.string().max(200),
  size: z.number().int().nonnegative(),
  contentBase64: z.string().optional(),
  inline: z.boolean().default(false),
  contentId: z.string().optional(),
});

export const inboundMailSchema = z.object({
  providerEventId: z.string().min(1).max(500),
  mailbox: mailAddressSchema,
  messageId: z.string().min(1).max(998),
  inReplyTo: z.string().max(998).optional(),
  references: z.array(z.string().max(998)).max(200).default([]),
  from: mailAddressSchema,
  fromName: z.string().max(500).optional(),
  to: z.array(mailAddressSchema).min(1).max(200),
  cc: z.array(mailAddressSchema).max(200).default([]),
  subject: z.string().max(998).default("(no subject)"),
  text: z.string().max(5_000_000).optional(),
  html: z.string().max(5_000_000).optional(),
  headers: z.record(z.string(), z.string()).default({}),
  rawMimeKey: z.string().max(1_000).optional(),
  attachments: z.array(inboundAttachmentSchema).default([]),
});

export type ComposeMailInput = z.infer<typeof composeMailSchema>;
export type InboundMailInput = z.infer<typeof inboundMailSchema>;

export const smtpSubmissionSchema = composeMailBaseSchema
  .omit({ mailboxId: true })
  .extend({
    from: mailAddressSchema,
  })
  .refine((value) => value.text || value.html, {
    message: "An email body is required",
  })
  .refine(
    (value) => value.to.length + value.cc.length + value.bcc.length <= 50,
    {
      message: "An email cannot have more than 50 total recipients",
      path: ["to"],
    },
  );
