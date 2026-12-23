import { z } from "zod";

const name = z.string().min(1).max(63);

const ruleSchema = z.discriminatedUnion("who", [
  z.object({ who: z.literal("nobody") }),
  z.object({ who: z.literal("everyone") }),
  z.object({ who: z.literal("signed_in") }),
  z.object({ who: z.literal("owner"), column: name }),
  z.object({
    who: z.literal("custom"),
    sql: z.string().trim().min(1, "Write the condition").max(4_000),
  }),
]);

/** A rule read back from the note left on its policy. */
export const storedRuleSchema = ruleSchema;

export const tableRulesSchema = z.object({
  table: name,
  open: z.boolean(),
  rules: z.object({
    select: ruleSchema,
    insert: ruleSchema,
    update: ruleSchema,
    delete: ruleSchema,
  }),
});

export const liveTableSchema = z.object({ table: name, live: z.boolean() });

export const apiSignInSchema = z.union([
  /** One of the account's own Auth apps. */
  z.object({ authAppId: z.string().min(1).max(100) }),
  z.object({
    issuer: z.url({ protocol: /^https$/, error: "Use an https address" }),
    audience: z.string().trim().min(1, "Enter the audience").max(200),
  }),
  z.object({ none: z.literal(true) }),
]);

export const apiKeyLookupSchema = z.object({ key: z.string().min(1).max(100) });
