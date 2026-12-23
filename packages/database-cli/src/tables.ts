/** Their tables: what's in them as types, changes to them, and rows in and out. */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import { NOTE, write } from "./build";
import { askAny, type Connection, type Project, Said } from "./project";

interface Table {
  name: string;
  columns: {
    name: string;
    type: string;
    values: string[] | null;
    list: boolean;
    nullable: boolean;
  }[];
  /** The tables its foreign keys point at. */
  points: string[];
}

const NUMBERS = /^(smallint|integer|bigint|real|double precision|numeric|decimal|money|oid)(\(|$)/;

/** What a column holds, as it comes out of the API. */
function typeOf({ list, nullable, type, values }: Table["columns"][number]) {
  let one = "string";
  if (values) one = values.map((value) => JSON.stringify(value)).join(" | ") || "never";
  else if (NUMBERS.test(type) && type !== "money") one = "number";
  else if (type === "boolean") one = "boolean";
  else if (type === "json" || type === "jsonb") one = "any";
  if (list) one = one.includes("|") ? `(${one})[]` : `${one}[]`;
  return nullable && one !== "any" ? `${one} | null` : one;
}

const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

export function tableTypes(tables: Table[]): string {
  const names = new Set(tables.map(({ name }) => name));
  const block = (lines: string[]) => lines.map((line) => `\n      ${line}`).join("");
  const rows = tables.map(
    ({ columns, name }) =>
      `    ${key(name)}: {${block(columns.map((one) => `${key(one.name)}: ${typeOf(one)};`))}\n    };`,
  );
  const joins = tables.map(({ name, points }) => {
    const one = points.filter((other) => names.has(other));
    const many = tables.filter((other) => other.points.includes(name) && !one.includes(other.name));
    const all = [
      ...one.map((other) => `${key(other)}: "one";`),
      ...many.map((other) => `${key(other.name)}: "many";`),
    ];
    return `    ${key(name)}: {${block(all)}${all.length ? "\n    " : ""}};`;
  });
  return `${NOTE}
declare global {
  interface MultivrsTables {
${rows.join("\n")}
  }
  interface MultivrsRelations {
${joins.join("\n")}
  }
}

export {};
`;
}

/** Write what the database has now. Returns how many tables. */
export async function writeTypes(project: Project, to: Connection): Promise<number> {
  const { data } = await askAny<{ data: Table[] }>(to, "GET", "/database/tables");
  const folder = join(project.folder, "_generated");
  mkdirSync(folder, { recursive: true });
  write(join(folder, "tables.ts"), tableTypes(data));
  return data.length;
}

const migrationsIn = ({ folder }: Project) => join(folder, "migrations");

function migrationFiles(project: Project) {
  const folder = migrationsIn(project);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(folder, name), "utf8") }));
}

/** Apply those that aren't yet, oldest first. Returns their names. */
export async function migrate(project: Project, to: Connection): Promise<string[]> {
  const files = migrationFiles(project);
  if (!files.length) return [];
  return (await askAny<{ data: string[] }>(to, "POST", "/database/migrations", files)).data;
}

export async function migrationStates(project: Project, to: Connection) {
  type Done = { name: string; at: string };
  const { data } = await askAny<{ data: Done[] }>(to, "GET", "/database/migrations");
  const done = new Map(data.map(({ at, name }) => [name, at]));
  const here = migrationFiles(project).map(({ name }) => name);
  const names = [...new Set([...here, ...done.keys()])].sort();
  return names.map((name) => ({ at: done.get(name) ?? null, here: here.includes(name), name }));
}

/** An empty one, named so that it comes after those there are. */
export function newMigration(project: Project, title: string): string {
  const folder = migrationsIn(project);
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const file = join(folder, `${stamp}_${words || "change"}.sql`);
  writeFileSync(file, `-- ${title}\n`);
  return file;
}

/** Lines of CSV, with quotes, commas and new lines inside values as they are. */
export function fromCsv(text: string): Record<string, string | null>[] {
  const rows: (string | null)[][] = [[]];
  let value = "";
  let quoted = false;
  let inside = false;
  const end = () => {
    // Nothing between two commas is no value; "" is an empty one.
    rows.at(-1)?.push(value === "" && !quoted ? null : value);
    value = "";
    quoted = false;
  };
  for (let at = text.charCodeAt(0) === 0xfeff ? 1 : 0; at < text.length; at += 1) {
    const letter = text[at];
    if (inside) {
      if (letter !== '"') value += letter;
      else if (text[at + 1] === '"') {
        value += '"';
        at += 1;
      } else inside = false;
    } else if (letter === '"' && value === "") {
      inside = true;
      quoted = true;
    } else if (letter === ",") end();
    else if (letter === "\n") {
      end();
      rows.push([]);
    } else if (letter !== "\r") value += letter;
  }
  if (inside) throw new Said("A quote in the CSV never ends.");
  end();
  const [names = [], ...rest] = rows.filter((row) => row.length > 1 || row[0] !== null);
  return rest.map((row, at) => {
    if (row.length !== names.length) {
      throw new Said(`Row ${at + 1} has ${row.length} values for ${names.length} columns.`);
    }
    return Object.fromEntries(names.map((name, place) => [String(name), row[place] ?? null]));
  });
}

const cell = (value: unknown) => {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return text === "" || /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

function readRows(file: string): Record<string, unknown>[] {
  if (!existsSync(file)) throw new Said(`There's no file ${file}.`);
  const text = readFileSync(file, "utf8");
  if (extname(file) === ".csv") return fromCsv(text);
  try {
    const rows = /^\s*\[/.test(text)
      ? JSON.parse(text)
      : text
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line));
    if (rows.every((row: unknown) => row && typeof row === "object")) return rows;
  } catch {
    // Said below.
  }
  throw new Said(`${file} has to be a .csv, a JSON list, or a JSON object on each line.`);
}

/** Pieces small enough for one request each. */
function* pieces<T>(all: T[], most: number): Generator<T[]> {
  let piece: T[] = [];
  let size = 0;
  for (const one of all) {
    const more = Buffer.byteLength(JSON.stringify(one)) + 1;
    if (piece.length && (piece.length >= most || size + more > 900_000)) {
      yield piece;
      piece = [];
      size = 0;
    }
    piece.push(one);
    size += more;
  }
  if (piece.length) yield piece;
}

interface Place {
  /** A table, or a collection of documents. */
  name: string;
  documents: boolean;
}

export async function importRows(
  to: Connection,
  { documents, name }: Place,
  file: string,
  tell: (done: number, all: number) => void,
): Promise<number> {
  const rows = readRows(file);
  let done = 0;
  for (const piece of pieces(rows, documents ? 100 : 1_000)) {
    try {
      if (documents) {
        // Those exported keep their ids, so doing it twice doesn't double them.
        const writes = piece.map(({ _createdAt, _id, _score, _updatedAt, _version, ...data }) =>
          _id === undefined || _id === null
            ? { collection: name, data, do: "create" }
            : { collection: name, data, do: "set", id: String(_id) },
        );
        await askAny(to, "POST", "/v1/documents/~batch", writes);
      } else await askAny(to, "POST", `/v1/${encodeURIComponent(name)}`, piece);
    } catch (error) {
      throw new Said(
        `Rows ${done + 1} to ${done + piece.length} weren't added: ${(error as Error).message}\n${done} before them were.`,
      );
    }
    done += piece.length;
    tell(done, rows.length);
  }
  return done;
}

export async function exportRows(
  to: Connection,
  { documents, name }: Place,
  file: string,
): Promise<number> {
  const end = extname(file);
  if (![".csv", ".json", ".jsonl"].includes(end)) {
    throw new Said("Name the file something.csv, something.json or something.jsonl.");
  }
  const { data: tables } = await askAny<{ data: Table[] }>(to, "GET", "/database/tables");
  const table = tables.find((one) => one.name === name);
  if (!documents && !table) throw new Said(`There's no table called ${name}.`);
  let columns = table?.columns.map((one) => one.name) ?? [];
  const add = (text: string) => appendFileSync(file, text);
  writeFileSync(file, "");
  let count = 0;
  const put = (rows: Record<string, unknown>[]) => {
    if (end === ".csv") {
      // Documents may differ, so theirs are the first page's fields.
      if (!columns.length) columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
      if (!count) add(`${columns.map(cell).join(",")}\n`);
      add(rows.map((row) => `${columns.map((one) => cell(row[one])).join(",")}\n`).join(""));
    } else if (end === ".jsonl") add(rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
    else add(rows.map((row, at) => `${count + at ? ",\n" : "[\n"}${JSON.stringify(row)}`).join(""));
    count += rows.length;
  };
  let after: string | null = null;
  do {
    const query = new URLSearchParams({ limit: "1000" });
    if (documents && after) query.set("after", after);
    else if (!documents) {
      // In a fixed order, or rows could move between pages.
      query.set("order", columns.join(","));
      query.set("offset", String(count));
    }
    const path = documents ? "documents/" : "";
    const page: { data: Record<string, unknown>[]; next?: string | null } = await askAny(
      to,
      "GET",
      `/v1/${path}${encodeURIComponent(name)}?${query}`,
    );
    put(page.data);
    after = documents ? (page.next ?? null) : page.data.length === 1_000 ? "more" : null;
  } while (after);
  if (end === ".json") add(count ? "\n]\n" : "[]\n");
  return count;
}
