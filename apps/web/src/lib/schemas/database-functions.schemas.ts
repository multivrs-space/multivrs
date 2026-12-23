import { z } from "zod";

/** `messages.list`, or `admin.outside.get` for one in a folder. */
export const functionNameSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z_$][\w$.-]*$/, "That isn't a function's name");

export const functionVariableNameSchema = z
  .string()
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]{0,63}$/,
    "Use letters, numbers and _, not starting with a number",
  );

export const setFunctionVariableSchema = z.object({
  name: functionVariableNameSchema,
  value: z.string().max(32_768, "A variable holds at most 32 KB"),
});

export const deleteFunctionVariableSchema = z.object({
  name: functionVariableNameSchema,
});

export const runFunctionSchema = z.object({
  name: functionNameSchema,
  args: z.record(z.string(), z.unknown()),
  /** The id of whoever to run it as. */
  as: z.string().max(200).optional(),
});

export const rollBackFunctionsSchema = z.object({
  id: z.number().int().positive(),
});

export const cancelFunctionJobSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
});

export const functionLogsSchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().nonnegative().optional(),
  errors: z.enum(["true"]).optional(),
  function: z.string().max(400).optional(),
});
