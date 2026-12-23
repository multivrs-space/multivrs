type Schema = Record<string, unknown>;

/** An example of what a JSON Schema asks for, to fill in. */
export function exampleOf(
  schema: Schema | null | undefined,
  depth = 0,
): unknown {
  if (!schema || depth > 5) return null;
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (Array.isArray(schema.anyOf)) {
    return exampleOf(schema.anyOf[0] as Schema, depth + 1);
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case "string":
      return "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "array":
      return [];
    case "object": {
      const fields = (schema.properties ?? {}) as Record<string, Schema>;
      const needed = (schema.required ?? []) as string[];
      return Object.fromEntries(
        needed.map((name) => [name, exampleOf(fields[name], depth + 1)]),
      );
    }
    default:
      return null;
  }
}

/** Its arguments in a few words: `room, body, likes?`. */
export function argsLine(schema: Schema | null): string {
  const names = Object.keys((schema?.properties ?? {}) as object);
  const needed = (schema?.required ?? []) as string[];
  return names
    .map((name) => (needed.includes(name) ? name : `${name}?`))
    .join(", ");
}
