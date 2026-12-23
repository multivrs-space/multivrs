/** Your database's automatic API, from a browser or a server. */
import { type Batch, type Collection, collection, sendBatch } from "./documents";
import { LiveConnection, type Watchable } from "./live";
import { caller, type DataOptions, type Steps } from "./shared";

export type {
  Batch,
  Changes,
  Collection,
  Document,
  DocumentOperator,
  DocumentPage,
  DocumentQuery,
} from "./documents";
export type { Live, Watchable } from "./live";
export { DataError, type DataOptions } from "./shared";

export type Operator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike";

type Column<Row> = Extract<keyof Row, string>;
type Value = string | number | boolean | Date;

/** Some rows of a table. Each step gives a new one, so any can be kept. */
export interface Query<Row> extends Watchable<Row> {
  where(column: Column<Row>, operator: Operator, value: Value): Query<Row>;
  whereIn(column: Column<Row>, values: Value[]): Query<Row>;
  whereNull(column: Column<Row>): Query<Row>;
  whereNotNull(column: Column<Row>): Query<Row>;
  order(column: Column<Row>, direction?: "asc" | "desc"): Query<Row>;
  /** At most 1,000, which is also what you get without it. */
  limit(rows: number): Query<Row>;
  offset(rows: number): Query<Row>;
  /** The rows, with only some columns if you name them. */
  rows<Name extends Column<Row> = Column<Row>>(columns?: Name[]): Promise<Pick<Row, Name>[]>;
  first(): Promise<Row | null>;
  count(): Promise<number>;
  /** Change the rows. Needs a `where`. Returns how many changed. */
  update(changes: Partial<Row>): Promise<number>;
  /** Delete the rows. Needs a `where`. Returns how many there were. */
  delete(): Promise<number>;
}

export interface Table<Row> extends Query<Row> {
  /** Add rows. Returns how many. */
  insert(rows: Partial<Row> | Partial<Row>[]): Promise<number>;
  /** Add one row and get it back, with what the database filled in. */
  create(row: Partial<Row>): Promise<Row>;
  /** Add rows, or change those already there by these columns. */
  upsert(rows: Partial<Row> | Partial<Row>[], by: Column<Row>[]): Promise<number>;
}

export interface Data {
  table<Row extends object = Record<string, unknown>>(name: string): Table<Row>;
  /** A collection of JSON documents. */
  documents<Body extends object = Record<string, unknown>>(name: string): Collection<Body>;
  /** Several changes to documents that all happen, or none do. At most 100. */
  batch(changes: Batch[]): Promise<void>;
  /** Call this when someone signs in or out, so live rows become theirs. */
  signInChanged(): void;
}

export function createData(options: DataOptions): Data {
  const call = caller(options);
  const live = new LiveConnection(options);

  function query<Row>(table: string, filters: Steps, shape: Steps): Query<Row> {
    const filter = (text: string) => query<Row>(table, [...filters, ["filter", text]], shape);
    const set = (name: string, value: string) =>
      query<Row>(table, filters, [...shape.filter(([one]) => one !== name), [name, value]]);
    const path = encodeURIComponent(table);
    const read = async (extra: Steps) => call("GET", path, [...filters, ...shape, ...extra]);
    return {
      ...live.watchable<Row>({ table, query: `${new URLSearchParams([...filters, ...shape])}` }),
      where: (column, operator, value) => filter(`${column}.${operator}.${text(value)}`),
      whereIn: (column, values) => filter(`${column}.in.${JSON.stringify(values.map(text))}`),
      whereNull: (column) => filter(`${column}.is.null`),
      whereNotNull: (column) => filter(`${column}.is.not_null`),
      order(column, direction = "asc") {
        const before = shape.find(([name]) => name === "order")?.[1];
        return set("order", [before, `${column}.${direction}`].filter(Boolean).join(","));
      },
      limit: (rows) => set("limit", String(rows)),
      offset: (rows) => set("offset", String(rows)),
      rows: async <Name extends Column<Row>>(columns?: Name[]) =>
        (await read(columns ? [["select", columns.join(",")]] : [])).data as Pick<Row, Name>[],
      first: async () =>
        (
          (
            await call("GET", path, [
              ...filters,
              ...shape.filter(([name]) => name !== "limit"),
              ["limit", "1"],
            ])
          ).data as Row[]
        )[0] ?? null,
      count: async () =>
        (await call("GET", path, [...filters, ["limit", "0"], ["count", "true"]])).count ?? 0,
      update: async (changes) => (await call("PATCH", path, filters, changes)).count ?? 0,
      delete: async () => (await call("DELETE", path, filters)).count ?? 0,
    };
  }

  return {
    table: <Row extends object>(name: string): Table<Row> => ({
      ...query<Row>(name, [], []),
      insert: async (rows) => (await call("POST", encodeURIComponent(name), [], rows)).count ?? 0,
      create: async (row) =>
        (
          (await call("POST", encodeURIComponent(name), [["select", "*"]], row)).data as Row[]
        )[0] as Row,
      upsert: async (rows, by) =>
        (await call("POST", encodeURIComponent(name), [["on_conflict", by.join(",")]], rows))
          .count ?? 0,
    }),
    documents: (name) => collection(call, live, name),
    batch: (changes) => sendBatch(call, changes),
    signInChanged: () => live.signInChanged(),
  };
}

const text = (value: Value) => (value instanceof Date ? value.toISOString() : String(value));
