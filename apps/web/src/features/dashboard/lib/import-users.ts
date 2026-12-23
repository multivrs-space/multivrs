/**
 * Users from another service's export, as Auth takes them. It reads JSON and
 * CSV in the browser, and knows the names the usual services give their
 * columns, so nobody has to edit the file first.
 */
export interface ImportedPerson {
  external_id?: string;
  email?: string;
  email_verified?: boolean;
  username?: string;
  name?: string;
  image_url?: string;
  public_metadata?: Record<string, unknown>;
  private_metadata?: Record<string, unknown>;
  unsafe_metadata?: Record<string, unknown>;
  created_at?: string;
  password_hash?: string;
  totp_secret?: string;
  identities?: unknown[];
  banned?: boolean;
}

export interface ReadUsers {
  people: ImportedPerson[];
  passwords: number;
  /** Columns that weren't used, so nothing goes missing quietly. */
  ignored: string[];
}

const NAMES = {
  external_id: ["external_id", "id", "user_id", "localid", "uid", "_id"],
  email: ["email", "primary_email_address", "email_address"],
  email_verified: [
    "email_verified",
    "emailverified",
    "email_confirmed_at",
    "email_verified_at",
    "verified_email_addresses",
  ],
  username: ["username"],
  name: ["name", "full_name", "displayname", "display_name"],
  first: ["first_name", "firstname", "given_name"],
  last: ["last_name", "lastname", "family_name"],
  image_url: [
    "image_url",
    "image",
    "picture",
    "photourl",
    "avatar_url",
    "profile_image_url",
  ],
  public_metadata: ["public_metadata", "raw_app_meta_data", "app_metadata"],
  private_metadata: ["private_metadata"],
  unsafe_metadata: [
    "unsafe_metadata",
    "raw_user_meta_data",
    "user_metadata",
    "metadata",
  ],
  created_at: ["created_at", "createdat"],
  password_hash: [
    "password_hash",
    "password_digest",
    "encrypted_password",
    "passwordhash",
    "password",
  ],
  totp_secret: ["totp_secret"],
  identities: ["identities"],
  banned: ["banned", "blocked", "disabled"],
} as const;

type Row = Record<string, unknown>;

/** Quotes, commas and line breaks inside quotes, as spreadsheets write them. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else quoted = false;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      row.push(cell);
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  row.push(cell);
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function rowsOf(text: string): Row[] {
  const file = text.replace(/^\uFEFF/, "").trim();
  if (!file) throw new Error("That file is empty.");
  if (/^[[{]/.test(file)) {
    let read: unknown;
    try {
      read = JSON.parse(file);
    } catch {
      // One person on each line, as some exports are.
      try {
        read = file.split("\n").flatMap((line) => {
          return line.trim() ? [JSON.parse(line)] : [];
        });
      } catch {
        throw new Error("That file isn't valid JSON.");
      }
    }
    const list = Array.isArray(read)
      ? read
      : ((read as { users?: unknown }).users ??
        (read as { data?: unknown }).data);
    if (!Array.isArray(list))
      throw new Error('Use a list of people, or an object with "users" in it.');
    return list.filter((one): one is Row => !!one && typeof one === "object");
  }
  const [header, ...rows] = parseCsv(file);
  if (!header || !rows.length)
    throw new Error("Use a CSV file with column names in its first row.");
  return rows.map((row) =>
    Object.fromEntries(
      header.map((name, column) => [name.trim(), row[column] ?? ""]),
    ),
  );
}

function isTrue(value: unknown, email: string | undefined): boolean {
  if (typeof value !== "string") return value === true;
  const said = value.trim().toLowerCase();
  if (!said || ["false", "f", "0", "no", "null"].includes(said)) return false;
  if (["true", "t", "1", "yes"].includes(said)) return true;
  // A list of the addresses that are proved, or the day it was.
  return said.includes("@")
    ? !!email && said.split(/[\s,;|]+/).includes(email.toLowerCase())
    : !Number.isNaN(Date.parse(said));
}

function objectOf(value: unknown): Row | undefined {
  let read = value;
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      read = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return read && typeof read === "object" && !Array.isArray(read)
    ? (read as Row)
    : undefined;
}

function dateOf(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  // Seconds or milliseconds, or a date as text.
  const number = /^\d{10,13}$/.test(text) ? Number(text) : null;
  const date = new Date(
    number === null ? text : text.length > 11 ? number : number * 1000,
  );
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function readUsers(text: string): ReadUsers {
  const rows = rowsOf(text);
  if (!rows.length) throw new Error("Nobody is in that file.");
  const used = new Set<string>();
  const seen = new Set<string>();
  const people = rows.map((row) => {
    const columns = new Map<string, string>();
    for (const name of Object.keys(row)) {
      columns.set(name.toLowerCase().replace(/[\s-]+/g, "_"), name);
      seen.add(name);
    }
    const find = (part: keyof typeof NAMES): unknown => {
      let found: unknown;
      for (const known of NAMES[part]) {
        const name = columns.get(known);
        if (name === undefined) continue;
        const value = row[name];
        const empty = value === null || value === undefined || value === "";
        // The first that says something; `id` too, beside `external_id`.
        if (found === undefined) used.add(name);
        if (found === undefined && !empty) found = value;
      }
      return found;
    };
    const words = (part: keyof typeof NAMES) => {
      const value = find(part);
      return typeof value === "string" || typeof value === "number"
        ? String(value).trim() || undefined
        : undefined;
    };
    const email = words("email");
    const both = [words("first"), words("last")].filter(Boolean).join(" ");
    const identities = find("identities");
    const person: ImportedPerson = {
      banned: isTrue(find("banned"), undefined) || undefined,
      created_at: dateOf(find("created_at")),
      email,
      email_verified: isTrue(find("email_verified"), email) || undefined,
      external_id: words("external_id"),
      identities: Array.isArray(identities)
        ? identities.filter((one) => one?.provider && one?.subject)
        : undefined,
      image_url: words("image_url"),
      name: words("name") ?? (both || undefined),
      // Firebase's only work with keys that aren't in its export.
      password_hash: columns.has("localid")
        ? undefined
        : words("password_hash"),
      private_metadata: objectOf(find("private_metadata")),
      public_metadata: objectOf(find("public_metadata")),
      totp_secret: words("totp_secret"),
      unsafe_metadata: objectOf(find("unsafe_metadata")),
      username: words("username"),
    };
    return person;
  });
  return {
    ignored: [...seen].filter((name) => !used.has(name)),
    passwords: people.filter((one) => one.password_hash).length,
    people,
  };
}
