import type { Watching } from "./database";
import type { Watchable } from "./live";
import type { Call, Steps } from "./shared";

/** What a document has besides its own fields. */
export type Document<Body> = Body & {
  _id: string;
  /** Goes up by one with every change. */
  _version: number;
  _createdAt: string;
  _updatedAt: string;
  /** How well it matched, when it was searched for. */
  _score?: number;
};

/** A field, one inside another (`author.name`), or `_id` and the dates. */
type Field<Body> =
  | Extract<keyof Body, string>
  | "_id"
  | "_createdAt"
  | "_updatedAt"
  | `${string}.${string}`;

export type DocumentOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  /** Is one of these. */
  | "in"
  /** Is a list with this in it. */
  | "contains";

export interface DocumentPage<Body> {
  documents: Document<Body>[];
  /** Pass it to `after` for the next page. Null at the end. */
  next: string | null;
}

/** Some documents. Each step gives a new one, so any can be kept. */
export interface DocumentQuery<Body> extends Watchable<Document<Body>> {
  where(field: Field<Body>, operator: DocumentOperator, value: unknown): DocumentQuery<Body>;
  /** Oldest first without it. */
  order(field: Field<Body>, direction?: "asc" | "desc"): DocumentQuery<Body>;
  /** At most 1,000; 100 without it. */
  limit(documents: number): DocumentQuery<Body>;
  after(next: string): DocumentQuery<Body>;
  /**
   * Documents with these words, best first, each with its `_score`. The last
   * word may be half typed, and small spelling mistakes are fine. The
   * collection says which fields to look in.
   */
  search(words: string): DocumentQuery<Body>;
  /** Those whose vector in this field is closest to this one, closest first. With `search`, both count. */
  near(field: Field<Body>, vector: number[]): DocumentQuery<Body>;
  list(): Promise<Document<Body>[]>;
  page(): Promise<DocumentPage<Body>>;
  first(): Promise<Document<Body> | null>;
}

/** Changes made where the document is, so two people's don't undo each other. */
export interface Changes<Body> {
  set?: Partial<Body> & Record<string, unknown>;
  increment?: Record<string, number>;
  /** Add to the end of a list. */
  push?: Record<string, unknown>;
  remove?: string[];
}

/** Only if the document is still at this version; "conflict" otherwise. */
interface IfVersion {
  version?: number;
}

export interface Collection<Body> extends DocumentQuery<Body> {
  get(id: string): Promise<Document<Body>>;
  /** Add one, with an `_id` of your own if you like. */
  create(body: Body & { _id?: string }): Promise<Document<Body>>;
  /** Replace the whole document, or make it if it isn't there. */
  set(id: string, body: Body, only?: IfVersion): Promise<Document<Body>>;
  update(id: string, changes: Changes<Body>, only?: IfVersion): Promise<Document<Body>>;
  delete(id: string, only?: IfVersion): Promise<void>;
}

/** One of several changes that happen together. */
export type Batch =
  | { do: "create"; collection: string; data: object }
  | { do: "set"; collection: string; id: string; data: object; version?: number }
  | {
      do: "update";
      collection: string;
      id: string;
      data: Changes<Record<string, unknown>>;
      version?: number;
    }
  | { do: "delete"; collection: string; id: string; version?: number };

export async function sendBatch(call: Call, changes: Batch[]): Promise<void> {
  if (changes.length) await call("POST", "documents/~batch", [], changes);
}

export function collection<Body extends object>(
  call: Call,
  live: Watching,
  name: string,
): Collection<Body> {
  const path = `documents/${encodeURIComponent(name)}`;
  const one = (id: string) => `${path}/${encodeURIComponent(id)}`;
  const only = (version?: number): Steps =>
    version === undefined ? [] : [["version", String(version)]];
  const changed = async (method: string, id: string, body: unknown, version?: number) =>
    (await call(method, one(id), only(version), body)).data as Document<Body>;

  function query(filters: Steps, shape: Steps): DocumentQuery<Body> {
    const set = (key: string, value: string) =>
      query(filters, [...shape.filter(([other]) => other !== key), [key, value]]);
    const page = async (steps: Steps): Promise<DocumentPage<Body>> => {
      const { data, next } = await call("GET", path, [...filters, ...steps]);
      return { documents: data as Document<Body>[], next: next ?? null };
    };
    return {
      ...live.watchable<Document<Body>>({
        collection: name,
        query: `${new URLSearchParams([...filters, ...shape])}`,
      }),
      where: (field, operator, value) =>
        query([...filters, ["filter", JSON.stringify([field, operator, value ?? null])]], shape),
      order: (field, direction = "asc") => set("order", `${field}.${direction}`),
      limit: (documents) => set("limit", String(documents)),
      after: (next) => set("after", next),
      search: (words) => set("search", words),
      near: (field, vector) => set("near", JSON.stringify([field, vector])),
      list: async () => (await page(shape)).documents,
      page: () => page(shape),
      first: async () =>
        (await page([...shape.filter(([key]) => key !== "limit"), ["limit", "1"]])).documents[0] ??
        null,
    };
  }

  return {
    ...query([], []),
    get: async (id) => (await call("GET", one(id), [])).data as Document<Body>,
    create: async (body) => (await call("POST", path, [], body)).data as Document<Body>,
    set: (id, body, { version } = {}) => changed("PUT", id, body, version),
    update: (id, changes, { version } = {}) => changed("PATCH", id, changes, version),
    delete: async (id, { version } = {}) => {
      await call("DELETE", one(id), only(version));
    },
  };
}
