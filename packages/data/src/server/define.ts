import type { SendEmailOptions, SendEmailResponse } from "@multivrs/mail";
import type { Realtime } from "@multivrs/realtime";
import type { Storage } from "@multivrs/storage";
import type { Question, Table } from "../database";
import type { Batch, Collection, Document, DocumentPage, DocumentQuery } from "../documents";
import type { FunctionRef, Given, Kind, ResultOf } from "../references";
import type { BodyOf, SchemaDefinition } from "./schema";
import type { Fields, Infer, InferFields, Validator } from "./values";

/** An error whose words and data are for whoever called the function. */
export class AppError extends Error {
  override name = "AppError";
  readonly multivrs = "app";
  constructor(
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

type Changing = "update" | "delete" | "insert" | "create" | "upsert" | "set" | "live" | "key";

/** The same, without what changes anything. */
export type ReadOnly<T> = {
  [K in keyof T as K extends Changing ? never : K]: T[K] extends (...args: infer Args) => infer Next
    ? Next extends DocumentQuery<infer Body>
      ? (...args: Args) => ReadOnly<DocumentQuery<Body>>
      : T[K]
    : T[K];
};

type Sql = <Row extends object = Record<string, any>>(
  text: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Row[]>;

export interface Reader<S> {
  /** A collection of JSON documents. */
  documents<Name extends (keyof S & string) | (string & {})>(
    name: Name,
  ): ReadOnly<Collection<BodyOf<S, Name>>>;
  /** One of your Postgres tables. */
  table<Name extends keyof MultivrsTables & string>(
    name: Name,
  ): Question<MultivrsTables[Name], Name>;
  table<Row extends object = Record<string, any>>(name: string): Question<Row>;
  /** SQL of your own. What you put in `${}` is sent as a value, never as SQL. */
  sql: Sql;
}

export interface Writer<S> {
  documents<Name extends (keyof S & string) | (string & {})>(
    name: Name,
  ): Omit<Collection<BodyOf<S, Name>>, "live" | "key">;
  table<Name extends keyof MultivrsTables & string>(
    name: Name,
  ): Omit<Table<MultivrsTables[Name], Name>, "live" | "key">;
  table<Row extends object = Record<string, any>>(name: string): Omit<Table<Row>, "live" | "key">;
  batch(changes: Batch[]): Promise<void>;
  sql: Sql;
}

/** Who is calling, from the sign-in this database trusts. */
export interface Auth {
  /** Null when nobody is signed in. */
  userId: string | null;
  /** Everything the sign-in says about them. */
  claims: Record<string, unknown> | null;
  /** Their id, or an error for whoever isn't signed in. */
  require(): string;
}

export interface Scheduler {
  /** Run a mutation or action after this many milliseconds. Returns its id. */
  after<Ref extends FunctionRef<"mutation" | "action">>(
    ms: number,
    ref: Ref,
    ...args: Given<Ref>
  ): Promise<string>;
  at<Ref extends FunctionRef<"mutation" | "action">>(
    when: Date | number,
    ref: Ref,
    ...args: Given<Ref>
  ): Promise<string>;
  /** Stop one that hasn't started. */
  cancel(id: string): Promise<void>;
}

interface Common {
  auth: Auth;
  /** Your variables, set in the dashboard or with the command line. */
  env: Record<string, string | undefined>;
  runQuery<Ref extends FunctionRef<"query">>(ref: Ref, ...args: Given<Ref>): Promise<ResultOf<Ref>>;
}

export interface QueryContext<S = any> extends Common {
  db: Reader<S>;
}

export interface MutationContext<S = any> extends Common {
  db: Writer<S>;
  scheduler: Scheduler;
  /** In this same transaction. If it throws, only its own changes are undone. */
  runMutation<Ref extends FunctionRef<"mutation">>(
    ref: Ref,
    ...args: Given<Ref>
  ): Promise<ResultOf<Ref>>;
}

export interface ActionContext<S = any> extends Common {
  /** Your project's files. Needs the variable MULTIVRS_PROJECT_KEY. */
  storage: Storage;
  /** Send to your realtime channels. Needs the variable MULTIVRS_PROJECT_KEY. */
  realtime: Realtime;
  /** Send email. Needs the variable MULTIVRS_API_KEY. */
  mail: { send(message: SendEmailOptions): Promise<SendEmailResponse | null> };
  /**
   * Each call is saved on its own. For several that have to happen together,
   * use `batch` or a mutation.
   */
  db: Writer<S>;
  scheduler: Scheduler;
  /** In a transaction of its own. */
  runMutation<Ref extends FunctionRef<"mutation">>(
    ref: Ref,
    ...args: Given<Ref>
  ): Promise<ResultOf<Ref>>;
  runAction<Ref extends FunctionRef<"action">>(
    ref: Ref,
    ...args: Given<Ref>
  ): Promise<ResultOf<Ref>>;
}

export interface Defined<
  K extends Kind = Kind,
  Visible extends "public" | "internal" = "public" | "internal",
  Args = any,
  Result = any,
> {
  readonly multivrs: "function";
  readonly kind: K;
  readonly visibility: Visible;
  readonly args: Fields;
  readonly returns?: Validator<any>;
  readonly handler: (ctx: any, args: any) => unknown;
  /** How often to try again when it fails and nobody is waiting for it. */
  readonly retries?: number;
  readonly starts?: Starts;
  /** Only for types: what `api.file.name` is. */
  readonly reference: FunctionRef<K, Args, Result>;
}

type Define<K extends Kind, Visible extends "public" | "internal", Context> = <
  F extends Fields = {},
  R extends Validator<any> = Validator<any>,
  Result = Infer<R>,
>(what: {
  /** What it takes. Anything else is refused before your code runs. */
  args?: F;
  /** What it gives, checked too. */
  returns?: R;
  /**
   * For an action that's scheduled: how often to try again if it fails. None
   * when left out, as it may have done half its work. Mutations never do half.
   */
  retries?: K extends "action" ? number : never;
  handler: (ctx: Context, args: InferFields<F>) => Promise<Result> | Result;
}) => Defined<K, Visible, InferFields<F>, Awaited<Result>>;

const define =
  <K extends Kind, Visible extends "public" | "internal", Context>(
    kind: K,
    visibility: Visible,
  ): Define<K, Visible, Context> =>
  ({ args, handler, retries, returns }) => ({
    multivrs: "function",
    args: args ?? {},
    handler,
    kind,
    retries,
    returns,
    visibility,
    reference: {},
  });

/** One that nobody calls: it's an action that something else starts. */
const starting = <Args>(
  starts: Starts,
  handler: (ctx: any, given: any) => unknown,
  retries?: number,
): Defined<"action", "internal", Args, void> => ({
  multivrs: "function",
  args: {},
  handler,
  kind: "action",
  reference: {},
  retries,
  starts,
  visibility: "internal",
});

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD";

export type Every =
  | { seconds: number }
  | { minutes: number }
  | { hours: number }
  /** Five fields, in UTC: `0 9 * * 1` is every Monday at 9:00. */
  | { cron: string };

export type ChangeKind = "insert" | "update" | "delete";

/** What happened to a row or a document. */
export interface Change<Row> {
  type: ChangeKind;
  /** As it is now. Null when it was deleted. */
  now: Row | null;
  /** As it was. Null when it's new. */
  before: Row | null;
}

/** What makes a function run by itself. */
export type Starts =
  | { by: "clock"; every: Every }
  | { by: "request"; path: string; method: Method }
  | { by: "change"; of: "table" | "documents"; name: string; when: ChangeKind[] };

const EVERY_CHANGE: ChangeKind[] = ["insert", "update", "delete"];

/** The ways to make a function, knowing what your schema holds. */
export const createFunctions = <S extends SchemaDefinition = any>() => ({
  /** Reads. Pages can watch it, and it runs again when what it read changes. */
  query: define<"query", "public", QueryContext<S>>("query", "public"),
  /** Changes things, all of them or none. */
  mutation: define<"mutation", "public", MutationContext<S>>("mutation", "public"),
  /** Talks to the rest of the world, and to the database through the others. */
  action: define<"action", "public", ActionContext<S>>("action", "public"),
  /** The same three, that only your own functions can call. */
  internalQuery: define<"query", "internal", QueryContext<S>>("query", "internal"),
  internalMutation: define<"mutation", "internal", MutationContext<S>>("mutation", "internal"),
  internalAction: define<"action", "internal", ActionContext<S>>("action", "internal"),
  /** Runs by itself, by the clock. */
  cron: (what: { every: Every; retries?: number; handler: (ctx: ActionContext<S>) => unknown }) =>
    starting<{}>({ by: "clock", every: what.every }, what.handler, what.retries),
  /** Answers a web address of its own: for webhooks, files, or a small API. */
  http: (what: {
    /** `/stripe`, or `/files/*` for everything below. */
    path: string;
    /** POST when left out. */
    method?: Method;
    handler: (ctx: ActionContext<S>, request: Request) => Promise<Response> | Response;
  }) =>
    starting<{}>({ by: "request", method: what.method ?? "POST", path: what.path }, what.handler),
  /**
   * Runs after a document or a row changed, whoever changed it, and only if
   * the change was saved. Tried again up to 3 times if it fails.
   */
  onChange: <Name extends (keyof S & string) | (string & {}), Row = Record<string, any>>(
    what: { when?: ChangeKind[]; retries?: number } & (
      | {
          documents: Name;
          table?: undefined;
          handler: (ctx: ActionContext<S>, change: Change<Document<BodyOf<S, Name>>>) => unknown;
        }
      | {
          table: string;
          documents?: undefined;
          handler: (ctx: ActionContext<S>, change: Change<Row>) => unknown;
        }
    ),
  ) =>
    starting<{}>(
      {
        by: "change",
        when: what.when ?? EVERY_CHANGE,
        ...(what.table !== undefined
          ? { name: what.table, of: "table" as const }
          : { name: what.documents, of: "documents" as const }),
      },
      what.handler,
      what.retries ?? 3,
    ),
});

export type { Document, DocumentPage };
