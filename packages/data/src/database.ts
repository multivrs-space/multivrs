/** Tables and documents, however the requests are sent. */
import { type Batch, type Collection, collection, sendBatch } from "./documents";
import type { Watchable } from "./live";
import type { Call, Steps } from "./shared";

export type Operator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike";

type Column<Row> = Extract<keyof Row, string>;
type Value = string | number | boolean | Date;

declare global {
  /** Your tables, their rows as they are. `multivrs-db types` writes it. */
  interface MultivrsTables {}
  /** Which tables go with which, and whether a row has one or many of them. */
  interface MultivrsRelations {}
  /** What your collections hold, from your schema. */
  interface MultivrsDocuments {}
}

type Named<All> = keyof All & string;
/** A row of this table, as far as it's known. */
type RowOf<Name> = Name extends keyof MultivrsTables
  ? MultivrsTables[Name]
  : Record<string, unknown>;
type RelationsOf<Name> = Name extends keyof MultivrsRelations ? MultivrsRelations[Name] : {};
/** The tables a foreign key joins to this one, or any where we don't know. */
type Neighbour<Name> = Named<RelationsOf<Name>> | (string & {});
type Joined<Name, Other, Row> = Other extends keyof RelationsOf<Name>
  ? RelationsOf<Name>[Other] extends "one"
    ? Row | null
    : Row[]
  : any;

/** One test: `["status", "eq", "paid"]`, or `["paid_at", "is", null]`. */
export type Test<Row> =
  | [column: Column<Row>, operator: Operator, value: Value]
  | [column: Column<Row>, operator: "in", values: Value[]]
  | [column: Column<Row>, operator: "is", value: null];

export interface TotalsOf<Row, By extends Column<Row>> {
  /** One answer for each different value of these. */
  by?: By[];
  count?: boolean;
  sum?: Column<Row>[];
  average?: Column<Row>[];
  least?: Column<Row>[];
  most?: Column<Row>[];
}

export type Totals<Row, By extends Column<Row>> = Pick<Row, By> & {
  count: number;
  sum: Record<string, number | null>;
  average: Record<string, number | null>;
  least: Record<string, any>;
  most: Record<string, any>;
};

export interface Joining {
  /** What to call it in each row. The table's own name when left out. */
  as?: string;
  /** The foreign key's column, where there's more than one between the two. */
  by?: string;
  /** For a table that points at itself: the rows that point at this one. */
  many?: boolean;
}

type Next<Row, Name extends string, Can> = Can extends "read"
  ? Question<Row, Name>
  : Query<Row, Name>;

/** Which rows, and what of them. Each step gives a new one, so any can be kept. */
export interface Question<Row, Name extends string = string, Can = "read"> {
  where(column: Column<Row>, operator: Operator, value: Value): Next<Row, Name, Can>;
  whereIn(column: Column<Row>, values: Value[]): Next<Row, Name, Can>;
  whereNull(column: Column<Row>): Next<Row, Name, Can>;
  whereNotNull(column: Column<Row>): Next<Row, Name, Can>;
  /** Rows for which at least one of these is so. */
  whereAny(tests: Test<Row>[]): Next<Row, Name, Can>;
  /**
   * Rows with all these words somewhere in these columns, best first unless
   * you order them. The last word may be half typed.
   */
  search(words: string, columns: Column<Row>[]): Next<Row, Name, Can>;
  /** Closest first to this vector, by a column that holds vectors. */
  near(column: Column<Row>, vector: number[]): Next<Row, Name, Can>;
  /** Again for a second column, for rows where the first is the same. */
  order(column: Column<Row>, direction?: "asc" | "desc"): Next<Row, Name, Can>;
  /** At most 1,000, which is also what you get without it. */
  limit(rows: number): Next<Row, Name, Can>;
  offset(rows: number): Next<Row, Name, Can>;
  /** Only these columns. */
  select<Only extends Column<Row>>(...columns: Only[]): Next<Pick<Row, Only>, Name, Can>;
  /**
   * Each row with those of another table that a foreign key joins to it, all
   * in one request.
   *
   *     orders.with("customers").with("items", (items) => items.order("price"))
   */
  with<Other extends Neighbour<Name>, As extends string = Other, Theirs = RowOf<Other>>(
    table: Other,
    which?: (rows: Question<RowOf<Other>, Other>) => Question<Theirs, Other>,
    how?: Joining & { as?: As },
  ): Next<Row & { [Key in As]: Joined<Name, Other, Theirs> }, Name, Can>;
  /** The rows, with only some columns if you name them. */
  rows<Only extends Column<Row> = Column<Row>>(columns?: Only[]): Promise<Pick<Row, Only>[]>;
  first(): Promise<Row | null>;
  count(): Promise<number>;
  /** Numbers about the rows: `totals({ by: ["status"], count: true, sum: ["price"] })`. */
  totals<By extends Column<Row> = never>(what: TotalsOf<Row, By>): Promise<Totals<Row, By>[]>;
}

/** Some rows of a table, to read, watch or change. */
export interface Query<Row, Name extends string = string>
  extends Question<Row, Name, "all">,
    Watchable<Row> {
  /** Change the rows. Needs a `where`. Returns how many changed. */
  update(changes: Partial<Row>): Promise<number>;
  /** Delete the rows. Needs a `where`. Returns how many there were. */
  delete(): Promise<number>;
}

export interface Table<Row, Name extends string = string> extends Query<Row, Name> {
  /** Add rows. Returns how many. */
  insert(rows: Partial<Row> | Partial<Row>[]): Promise<number>;
  /** Add one row and get it back, with what the database filled in. */
  create(row: Partial<Row>): Promise<Row>;
  /** Add rows, or change those already there by these columns. */
  upsert(rows: Partial<Row> | Partial<Row>[], by: Column<Row>[]): Promise<number>;
}

export interface Database {
  /** One of your tables. Its rows have types once you've run `multivrs-db types`. */
  table<Name extends Named<MultivrsTables>>(name: Name): Table<MultivrsTables[Name], Name>;
  table<Row extends object = Record<string, any>>(name: string): Table<Row>;
  /** A collection of JSON documents, with types once it's in your schema. */
  documents<Name extends Named<MultivrsDocuments>>(name: Name): Collection<MultivrsDocuments[Name]>;
  documents<Body extends object = Record<string, any>>(name: string): Collection<Body>;
  /** Several changes to documents that all happen, or none do. At most 100. */
  batch(changes: Batch[]): Promise<void>;
}

/** What makes a query watchable, where that's possible. */
export interface Watching {
  watchable<Row>(question: { table: string; query: string }): Watchable<Row>;
  watchable<Row>(question: { collection: string; query: string }): Watchable<Row>;
}

/** What was asked so far, for a question inside another. */
const STEPS = Symbol("steps");

export function createDatabase(call: Call, live: Watching): Database {
  function query<Row>(table: string, filters: Steps, shape: Steps): Query<Row> {
    const filter = (text: string) => query<Row>(table, [...filters, ["filter", text]], shape);
    const add = (name: string, value: unknown) =>
      query<any>(table, [...filters, [name, JSON.stringify(value)]], shape);
    const set = (name: string, value: string) =>
      query<any>(table, filters, [...shape.filter(([one]) => one !== name), [name, value]]);
    const path = encodeURIComponent(table);
    const read = async (extra: Steps) => {
      const names = new Set(extra.map(([name]) => name));
      return call("GET", path, [
        ...filters,
        ...shape.filter(([name]) => name === "with" || !names.has(name)),
        ...extra,
      ]);
    };
    // What goes with a row, or how it looks, has no say in which rows change.
    const which = filters;
    return {
      ...live.watchable<Row>({ table, query: `${new URLSearchParams([...filters, ...shape])}` }),
      where: (column, operator, value) => filter(`${column}.${operator}.${text(value)}`),
      whereIn: (column, values) => filter(within(column, values)),
      whereNull: (column) => filter(`${column}.is.null`),
      whereNotNull: (column) => filter(`${column}.is.not_null`),
      whereAny: (tests) =>
        add(
          "any",
          tests.map(([column, operator, value]) =>
            operator === "in"
              ? within(column, value)
              : `${column}.${operator}.${value === null ? "null" : text(value)}`,
          ),
        ),
      search: (words, columns) => add("search", [words, columns]),
      near: (column, vector) => set("near", JSON.stringify([column, vector])),
      order(column, direction = "asc") {
        const before = shape.find(([name]) => name === "order")?.[1];
        return set("order", [before, `${column}.${direction}`].filter(Boolean).join(","));
      },
      limit: (rows) => set("limit", String(rows)),
      offset: (rows) => set("offset", String(rows)),
      select: (...columns) => set("select", columns.join(",")),
      with(other, which, { as, by, many } = {}) {
        const inner = which?.(query(other, [], [])) as { [STEPS]?: Steps } | undefined;
        const step = JSON.stringify([
          {
            table: other,
            by,
            called: as,
            many,
            query: `${new URLSearchParams(inner?.[STEPS] ?? [])}`,
          },
        ]);
        return query<any>(table, filters, [...shape, ["with", step]]);
      },
      rows: async <Only extends Column<Row>>(columns?: Only[]) =>
        (await read(columns ? [["select", columns.join(",")]] : [])).data as Pick<Row, Only>[],
      first: async () => ((await read([["limit", "1"]])).data as Row[])[0] ?? null,
      count: async () =>
        (await call("GET", path, [...which, ["limit", "0"], ["count", "true"]])).count ?? 0,
      totals: async (what) =>
        (await call("GET", path, [...which, ["totals", JSON.stringify(what)]])).data as any,
      update: async (changes) => (await call("PATCH", path, which, changes)).count ?? 0,
      delete: async () => (await call("DELETE", path, which)).count ?? 0,
      [STEPS]: [...filters, ...shape],
    } as Query<Row>;
  }

  return {
    table: <Row extends object>(name: string) => ({
      ...query<Row>(name, [], []),
      insert: async (rows: unknown) =>
        (await call("POST", encodeURIComponent(name), [], rows)).count ?? 0,
      create: async (row: unknown) =>
        (
          (await call("POST", encodeURIComponent(name), [["select", "*"]], row)).data as Row[]
        )[0] as Row,
      upsert: async (rows: unknown, by: string[]) =>
        (await call("POST", encodeURIComponent(name), [["on_conflict", by.join(",")]], rows))
          .count ?? 0,
    }),
    documents: (name: string) => collection(call, live, name),
    batch: (changes) => sendBatch(call, changes),
  } as Database;
}

const within = (column: string, values: Value[]) =>
  `${column}.in.${JSON.stringify(values.map(text))}`;
const text = (value: Value) => (value instanceof Date ? value.toISOString() : String(value));
