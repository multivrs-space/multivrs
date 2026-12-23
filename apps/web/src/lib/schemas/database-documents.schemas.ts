import { z } from "zod";

export const collectionNameSchema = z
  .string()
  .regex(
    /^[A-Za-z][A-Za-z0-9_-]{0,62}$/,
    "Start with a letter, then letters, numbers, - and _",
  );

/** One of a document's own fields, or one inside another: `author.name`. */
const field = z
  .string()
  .regex(
    /^(?!_)[A-Za-z0-9_]{1,63}(\.[A-Za-z0-9_]{1,63}){0,4}$/,
    "Use letters, numbers and _ in a field's name",
  );

const rule = z.discriminatedUnion("who", [
  z.object({ who: z.literal("nobody") }),
  z.object({ who: z.literal("everyone") }),
  z.object({ who: z.literal("signed_in") }),
  z.object({ who: z.literal("owner"), column: field }),
]);

export const collectionRulesSchema = z.object({
  select: rule,
  insert: rule,
  update: rule,
  delete: rule,
});

const jsonObject = z.record(z.string(), z.unknown());

export const createCollectionSchema = z.object({ name: collectionNameSchema });

export const updateCollectionSchema = z.object({
  rules: collectionRulesSchema.optional(),
  schema: jsonObject
    .nullable()
    .optional()
    .refine((value) => JSON.stringify(value ?? null).length <= 32_000, {
      error: "Keep the schema under 32 KB",
    }),
});

export const collectionIndexSchema = z.object({
  fields: z
    .array(z.union([field, z.enum(["_createdAt", "_updatedAt"])]))
    .min(1, "Name a field")
    .max(4, "An index has at most 4 fields")
    .refine((fields) => !fields[0]?.startsWith("_"), {
      error: "Start the index with one of the document's own fields",
    })
    .refine((fields) => new Set(fields).size === fields.length, {
      error: "Name each field once",
    }),
});

const documentId = z.string().min(1).max(200);

export const saveDocumentSchema = z.object({
  /** Left out for a new one with an id of ours. */
  id: documentId.optional(),
  /** The version that was edited; none for a new document. */
  version: z.number().int().positive().optional(),
  body: jsonObject.refine(
    (body) => !Object.keys(body).some((name) => name.startsWith("_")),
    { error: "Names starting with _ are kept for us" },
  ),
});

export const deleteDocumentSchema = z.object({ id: documentId });
