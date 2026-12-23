import {
  createMultivrs as create,
  type Multivrs,
  type MultivrsOptions,
  type SessionState,
} from "@multivrs/js";
import {
  type App,
  hasInjectionContext,
  type InjectionKey,
  inject,
  onScopeDispose,
  type ShallowRef,
  shallowRef,
} from "vue";

const KEY: InjectionKey<Multivrs> = Symbol.for("multivrs");

export type MultivrsPlugin = Multivrs & { install(app: App): void };

/**
 * Multivrs for your app: `app.use(createMultivrs({ … }))`. Keep what it gives
 * you to use it outside components, in a router guard for example.
 */
export function createMultivrs(options: MultivrsOptions = {}): MultivrsPlugin {
  const multivrs = create(options);
  // `Object.assign` would read `data`, which throws when there's no database.
  return Object.defineProperties({} as MultivrsPlugin, {
    ...Object.getOwnPropertyDescriptors(multivrs),
    install: {
      value(app: App) {
        app.provide(KEY, multivrs);
        app.onUnmount?.(() => multivrs.close());
      },
    },
  });
}

/** What `createMultivrs` made, inside a component. */
export function useMultivrs(): Multivrs {
  const found = hasInjectionContext() ? inject(KEY, null) : null;
  if (!found) {
    throw new Error("Multivrs: call app.use(createMultivrs({ … })) first, and use this in setup.");
  }
  return found;
}

/** A ref to what a store says, for as long as the component is there. */
export function refTo<State>(store: {
  state(): State;
  subscribe(listener: () => void): () => void;
}): Readonly<ShallowRef<State>> {
  const now = shallowRef(store.state());
  // A server renders once, so it has nothing to keep up with.
  if (typeof window !== "undefined") {
    onScopeDispose(
      store.subscribe(() => {
        now.value = store.state();
      }),
    );
    now.value = store.state();
  }
  return now;
}

export const useSession = (): Readonly<ShallowRef<SessionState>> => refTo(useMultivrs().source);
