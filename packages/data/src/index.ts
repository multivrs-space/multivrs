/** Your database's automatic API, from a browser or a server. */

export interface DataOptions {
  /** The API's address, on your database's API page. */
  url: string;
  /** The public key in browsers; the secret key only on your server. */
  key: string;
  /** The signed-in person's access token, asked for with every request. */
  token?: () => Promise<string | null> | string | null;
}

export type Operator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike";

export class DataError extends Error {
  override name = "DataError";
  constructor(
    message: string,
    readonly status: number,
    /** Such as "forbidden" or "conflict". */
    readonly code: string,
  ) {
    super(message);
  }
}

type Column<Row> = Extract<keyof Row, string>;
type Value = string | number | boolean | Date;

/** Some rows of a table. Each step gives a new one, so any can be kept. */
export interface Query<Row> {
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
}

interface Answer {
  data?: unknown[];
  count?: number;
  error?: { code?: string; message?: string };
}

type Steps = [name: string, value: string][];

export function createData({ key, token, url }: DataOptions): Data {
  const base = url.replace(/\/+$/, "");

  async function call(
    method: string,
    table: string,
    steps: Steps,
    body?: unknown,
  ): Promise<Answer> {
    const person = await token?.();
    const response = await fetch(
      `${base}/v1/${encodeURIComponent(table)}${steps.length ? `?${new URLSearchParams(steps)}` : ""}`,
      {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          "x-api-key": key,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(person ? { authorization: `Bearer ${person}` } : {}),
        },
        method,
      },
    );
    const answer = (await response.json().catch(() => null)) as Answer | null;
    if (response.ok && answer) return answer;
    throw new DataError(
      answer?.error?.message ?? `The database API answered ${response.status}`,
      response.status,
      answer?.error?.code ?? "unknown",
    );
  }

  function query<Row>(table: string, filters: Steps, shape: Steps): Query<Row> {
    const filter = (text: string) => query<Row>(table, [...filters, ["filter", text]], shape);
    const set = (name: string, value: string) =>
      query<Row>(table, filters, [...shape.filter(([one]) => one !== name), [name, value]]);
    const read = async (extra: Steps) => call("GET", table, [...filters, ...shape, ...extra]);
    return {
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
        ((
          await call("GET", table, [
            ...filters,
            ...shape.filter(([name]) => name !== "limit"),
            ["limit", "1"],
          ])
        ).data?.[0] as Row) ?? null,
      count: async () =>
        (await call("GET", table, [...filters, ["limit", "0"], ["count", "true"]])).count ?? 0,
      update: async (changes) => (await call("PATCH", table, filters, changes)).count ?? 0,
      delete: async () => (await call("DELETE", table, filters)).count ?? 0,
    };
  }

  return {
    table: <Row extends object>(name: string): Table<Row> => ({
      ...query<Row>(name, [], []),
      insert: async (rows) => (await call("POST", name, [], rows)).count ?? 0,
      create: async (row) => (await call("POST", name, [["select", "*"]], row)).data?.[0] as Row,
      upsert: async (rows, by) =>
        (await call("POST", name, [["on_conflict", by.join(",")]], rows)).count ?? 0,
    }),
  };
}

const text = (value: Value) => (value instanceof Date ? value.toISOString() : String(value));
