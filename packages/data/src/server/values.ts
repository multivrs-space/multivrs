/** What a function takes and what a document holds, checked and typed. */

type Json = Record<string, unknown>;

export interface Validator<T> {
  readonly type?: T;
  /** May be left out of an object. */
  readonly isOptional?: boolean;
  /** The same as JSON Schema, for what checks documents and shows forms. */
  readonly schema: Json;
  check(value: unknown, at: string): void;
}

export interface Optional<T> extends Validator<T | undefined> {
  readonly isOptional: true;
}

export type Infer<V> = V extends Validator<infer T> ? T : never;

export type Fields = Record<string, Validator<any>>;

type Shown<T> = { [K in keyof T]: T[K] } & {};
export type InferFields<F extends Fields> = Shown<
  { [K in keyof F as F[K] extends { isOptional: true } ? never : K]: Infer<F[K]> } & {
    [K in keyof F as F[K] extends { isOptional: true } ? K : never]?: Infer<F[K]>;
  }
>;

export class InvalidValue extends Error {
  override name = "InvalidValue";
  readonly code = "bad_request";
}

function fail(at: string, wanted: string): never {
  throw new InvalidValue(`${at || "The value"} has to be ${wanted}`);
}

const make = <T>(
  schema: Json,
  wanted: string,
  fits: (value: unknown) => boolean,
): Validator<T> => ({
  schema,
  check: (value, at) => {
    if (!fits(value)) fail(at, wanted);
  },
});

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function checkFields(fields: Fields, value: unknown, at: string): void {
  if (!isObject(value)) fail(at, "an object");
  const inside = (name: string) => (at ? `${at}.${name}` : name);
  for (const [name, one] of Object.entries(fields)) {
    if (value[name] === undefined) {
      if (!one.isOptional) throw new InvalidValue(`${inside(name)} is missing`);
    } else one.check(value[name], inside(name));
  }
  for (const [name, given] of Object.entries(value)) {
    if (given !== undefined && !Object.hasOwn(fields, name)) {
      throw new InvalidValue(`${inside(name)} isn't expected here`);
    }
  }
}

export const fieldsSchema = (fields: Fields): Json => ({
  type: "object",
  properties: Object.fromEntries(Object.entries(fields).map(([name, one]) => [name, one.schema])),
  required: Object.keys(fields).filter((name) => !fields[name]?.isOptional),
  additionalProperties: false,
});

export const v = {
  string: () => make<string>({ type: "string" }, "text", (value) => typeof value === "string"),
  number: () => make<number>({ type: "number" }, "a number", Number.isFinite),
  integer: () => make<number>({ type: "integer" }, "a whole number", Number.isSafeInteger),
  boolean: () =>
    make<boolean>({ type: "boolean" }, "true or false", (value) => typeof value === "boolean"),
  null: () => make<null>({ type: "null" }, "null", (value) => value === null),
  any: () => make<any>({}, "a value", (value) => value !== undefined),
  /** A date and time as text, as `new Date().toISOString()` gives. */
  date: () =>
    make<string>(
      { type: "string", format: "date-time" },
      "a date such as 2026-01-31T12:00:00Z",
      (value) =>
        typeof value === "string" &&
        /^\d{4}-\d\d-\d\dT/.test(value) &&
        !Number.isNaN(Date.parse(value)),
    ),
  /** The `_id` of a document in that collection. */
  id: (collection: string) =>
    make<string>(
      { type: "string", minLength: 1, maxLength: 200, description: `An _id in ${collection}` },
      `an _id in ${collection}`,
      (value) => typeof value === "string" && value.length > 0 && value.length <= 200,
    ),
  literal: <const T extends string | number | boolean>(value: T) =>
    make<T>({ const: value }, JSON.stringify(value), (given) => given === value),
  array: <V extends Validator<any>>(item: V): Validator<Infer<V>[]> => ({
    schema: { type: "array", items: item.schema },
    check(value, at) {
      if (!Array.isArray(value)) fail(at, "a list");
      value.forEach((one, place) => {
        item.check(one, `${at}[${place}]`);
      });
    },
  }),
  object: <F extends Fields>(fields: F): Validator<InferFields<F>> => ({
    schema: fieldsSchema(fields),
    check: (value, at) => checkFields(fields, value, at),
  }),
  /** An object with names you don't know beforehand, and one kind of value. */
  record: <V extends Validator<any>>(values: V): Validator<Record<string, Infer<V>>> => ({
    schema: { type: "object", additionalProperties: values.schema },
    check(value, at) {
      if (!isObject(value)) fail(at, "an object");
      for (const [name, one] of Object.entries(value)) values.check(one, `${at}.${name}`);
    },
  }),
  union: <V extends Validator<any>[]>(...choices: V): Validator<Infer<V[number]>> => ({
    schema: { anyOf: choices.map((one) => one.schema) },
    check(value, at) {
      const errors: string[] = [];
      for (const choice of choices) {
        try {
          choice.check(value, at);
          return;
        } catch (error) {
          errors.push((error as Error).message);
        }
      }
      throw new InvalidValue(errors.join(", or "));
    },
  }),
  optional: <V extends Validator<any>>(value: V): Optional<Infer<V>> => ({
    schema: value.schema,
    isOptional: true,
    check: (given, at) => value.check(given, at),
  }),
};
