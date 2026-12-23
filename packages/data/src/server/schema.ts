import { type Fields, fieldsSchema, type InferFields } from "./values";

/** A collection your code describes: its fields and its indexes. */
export interface CollectionDefinition<Body = any> {
  readonly body?: Body;
  readonly fields: Fields;
  readonly indexes: string[][];
  /** Make finding or sorting by these fields fast, in this order. */
  index(...fields: string[]): CollectionDefinition<Body>;
  readonly find: { text: string[]; vectors: Record<string, number> };
  /** Look for words in these fields, up to 4. Those in the first count most. */
  search(...fields: string[]): CollectionDefinition<Body>;
  /** This field holds an embedding with this many numbers: find those close to another. */
  vector(field: string, numbers: number): CollectionDefinition<Body>;
}

export function collection<F extends Fields>(
  fields: F,
  indexes: string[][] = [],
  find: { text: string[]; vectors: Record<string, number> } = { text: [], vectors: {} },
): CollectionDefinition<InferFields<F>> {
  return {
    fields,
    indexes,
    find,
    index: (...more) => collection(fields, [...indexes, more], find),
    search: (...text) => collection(fields, indexes, { ...find, text }),
    vector: (field, numbers) =>
      collection(fields, indexes, { ...find, vectors: { ...find.vectors, [field]: numbers } }),
  };
}

export type SchemaDefinition = Record<string, CollectionDefinition>;

/** What your collections hold. Deploying it checks what's there already. */
export const defineSchema = <S extends SchemaDefinition>(collections: S): S => collections;

/** Anything, for a collection the schema says nothing about, or without one. */
export type BodyOf<S, Name> = 0 extends S & 1
  ? Record<string, any>
  : Name extends keyof S
    ? S[Name] extends CollectionDefinition<infer Body>
      ? Body
      : never
    : Record<string, any>;

/** What each collection holds, by its name. */
export type BodiesOf<S> = { [Name in keyof S]: BodyOf<S, Name> };

export const describeSchema = (schema: SchemaDefinition) =>
  Object.entries(schema).map(([name, one]) => ({
    name,
    indexes: one.indexes,
    search: one.find,
    schema: fieldsSchema(one.fields),
  }));
