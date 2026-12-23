/** Your database's automatic API, and your functions, from a browser or a server. */
import { createDatabase, type Database } from "./database";
import { LiveConnection, type Watchable } from "./live";
import { type FunctionRef, type Given, nameOf, type ResultOf } from "./references";
import { caller, type DataOptions } from "./shared";

export type {
  Database,
  Joining,
  Operator,
  Query,
  Question,
  Table,
  Test,
  Totals,
} from "./database";
export type {
  Batch,
  Changes,
  Collection,
  Document,
  DocumentOperator,
  DocumentPage,
  DocumentQuery,
} from "./documents";
export { firstPages, type Listable, type Live, type Watchable } from "./live";
export type { ArgsOf, FunctionRef, Given, ReferencesTo, ResultOf } from "./references";
export { DataError, type DataOptions } from "./shared";

export interface Data extends Database {
  /** Run one of your queries, mutations or actions, and get what it returns. */
  run<Ref extends FunctionRef>(ref: Ref, ...args: Given<Ref>): Promise<ResultOf<Ref>>;
  /** One of your queries, to watch: its answer comes again when it changes. */
  query<Ref extends FunctionRef<"query">>(
    ref: Ref,
    ...args: Given<Ref>
  ): Watchable<ResultOf<Ref> extends (infer Row)[] ? Row : ResultOf<Ref>, ResultOf<Ref>>;
  /** Call this when someone signs in or out, so live rows become theirs. */
  signInChanged(): void;
}

export function createData(options: DataOptions): Data {
  const call = caller(options);
  const live = new LiveConnection(options);
  return {
    ...createDatabase(call, live),
    run: async (ref, ...[args]) =>
      (await call("POST", `functions/${encodeURIComponent(nameOf(ref))}`, [], args ?? {}))
        .data as never,
    query: (ref, ...[args]) =>
      live.watchable({
        function: nameOf(ref),
        args: (args ?? {}) as Record<string, unknown>,
      }),
    signInChanged: () => live.signInChanged(),
  };
}
