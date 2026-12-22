import { z } from "zod";

const GIGABYTE = 1024 ** 3;

export const pathnameSchema = z
  .string()
  .min(1)
  .max(900)
  .transform((value) => value.replace(/^\/+/, ""))
  .refine(
    (value) =>
      value.length > 0 &&
      value.split("/").every((part) => part && part !== "." && part !== ".."),
    "Use a path like photos/cat.jpg",
  );

export const prepareUploadSchema = z.object({
  pathname: pathnameSchema,
  contentType: z
    .string()
    .max(255)
    .regex(/^[\w.+-]+\/[\w.+-]+(;.*)?$/, "Not a content type")
    .default("application/octet-stream"),
  size: z
    .number()
    .int()
    .positive("The file is empty")
    .max(5 * GIGABYTE, "Files can be up to 5 GB"),
  visibility: z.enum(["public", "private"]).default("public"),
  /** Replace a file already at that path. */
  overwrite: z.boolean().default(false),
});

export const filePathSchema = z.object({ pathname: pathnameSchema });

export const fileUrlSchema = z.object({
  pathname: pathnameSchema,
  expiresIn: z.number().int().min(60).max(604_800).default(3_600),
});

export const deleteFilesSchema = z.object({
  pathnames: z.array(pathnameSchema).min(1).max(1_000),
});

export const listFilesSchema = z.object({
  prefix: z.string().max(900).default(""),
  cursor: z.string().max(900).optional(),
  limit: z.coerce.number().int().min(1).max(1_000).default(100),
});

export const projectKeySchema = z.object({
  /** Save it to the project's variables too. */
  connect: z.boolean().default(false),
  name: z.string().trim().min(1, "Name the key").max(60),
});

const channel = z
  .string()
  .regex(/^(\*|[\w:./-]{1,100}\*?)$/, "Use letters, numbers and : . / - _");

export const realtimeTokenSchema = z.object({
  /** Who is connecting, shown to others in the channel. */
  user: z.string().min(1).max(120).nullable().default(null),
  /** Channels they may listen to; `room:*` is all that start with `room:`. */
  listen: z.array(channel).max(20).default([]),
  /** Channels they may also send to. */
  send: z.array(channel).max(20).default([]),
  expiresIn: z.number().int().min(60).max(86_400).default(3_600),
});
