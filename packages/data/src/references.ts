/** Names of your functions, with what they take and give. */

export type Kind = "query" | "mutation" | "action";

declare const TAKES: unique symbol;
declare const GIVES: unique symbol;

/** `api.messages.list`: one of your functions, to call or to schedule. */
export interface FunctionRef<K extends Kind = Kind, Args = any, Result = any> {
  readonly kind?: K;
  readonly [TAKES]?: Args;
  readonly [GIVES]?: Result;
}

export type ArgsOf<Ref> = Ref extends FunctionRef<Kind, infer Args, unknown> ? Args : never;
export type ResultOf<Ref> = Ref extends FunctionRef<Kind, any, infer Result> ? Result : never;

/** Nothing to give when the function takes nothing. */
export type Given<Ref> = keyof ArgsOf<Ref> extends never
  ? [args?: ArgsOf<Ref>]
  : [args: ArgsOf<Ref>];

/** The same wherever this file is loaded, even twice. */
const NAME = Symbol.for("multivrs.function");

export function nameOf(ref: FunctionRef): string {
  const name = (ref as { [NAME]?: string } | undefined)?.[NAME];
  if (!name) throw new Error("That isn't a function of yours: use api.file.name.");
  return name;
}

/**
 * What a file exports, as references to it. Each is only looked at when it's
 * used, so a function can name another of its own file.
 */
export type ReferencesTo<Module, Visible extends "public" | "internal"> = {
  readonly [Name in keyof Module]: Module[Name] extends {
    readonly visibility: infer Is;
    readonly reference: infer Ref;
  }
    ? Is extends Visible
      ? Ref
      : `This one is ${Is & string}`
    : "This isn't a function";
};

/** Any path into this names the function there. */
export function references<Api>(path: string[] = []): Api {
  const made = new Map<string, unknown>();
  return new Proxy(
    {},
    {
      get(_, key) {
        if (key === NAME) return path.length > 1 ? path.join(".") : undefined;
        if (typeof key !== "string" || key === "then" || key === "toJSON") return undefined;
        const known = made.get(key) ?? references([...path, key]);
        made.set(key, known);
        return known;
      },
    },
  ) as Api;
}
