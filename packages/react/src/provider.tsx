"use client";

import type { DataOptions } from "@multivrs/data";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { type Appearance, AppearanceProvider } from "./appearance";
import { joinFromLink } from "./organizations";
import {
  ServerSession,
  type ServerSessionOptions,
  type SessionSource,
  type SessionState,
  sessionFrom,
} from "./session";
import type { Words } from "./words";

export interface MultivrsProviderProps {
  children?: ReactNode;
  /**
   * For an app with no server of its own: your Auth app's address. With
   * `clientId`, the browser signs people in itself. Leave both out when your
   * server has the Multivrs sign-in routes.
   */
  issuer?: string;
  /** Your Auth app's client id (`app_…`), with `issuer`. Never the secret key. */
  clientId?: string;
  /** Browser-only apps: where Auth sends people back. Default: your site's root. */
  redirectUri?: string;
  /**
   * Browser-only apps: your page with `<SignIn />` on it. Default: `/sign-in`.
   * `hosted` is the page Multivrs makes for you. An app with a server sets it
   * there, as MULTIVRS_AUTH_SIGN_IN_URL.
   */
  signInUrl?: string;
  /** Browser-only apps: your page with `<SignUp />` on it. Default: `signInUrl`. */
  signUpUrl?: string;
  /** Apps with a server: where its sign-in routes live. Default `/api/auth`. */
  basePath?: string;
  /**
   * Apps with a server: who was signed in when the page was rendered, so the
   * first paint already knows. `null` means nobody.
   */
  initialSession?: ServerSessionOptions["initial"];
  /** How every screen looks: a theme, colours, your logo, the page around sign-in. */
  appearance?: Appearance;
  /** The language for sign-in, such as `fr`. Default: your page's `lang`. */
  language?: string;
  /** Your own words, by the English ones: `{ "Sign in": "Log in" }`. */
  localization?: Words;
  /** Your database's address and public key, for `useData()`. */
  data?: Omit<DataOptions, "token">;
}

interface Multivrs {
  source: SessionSource;
  data?: Omit<DataOptions, "token">;
  words: Words;
}

const Context = createContext<Multivrs | null>(null);

/** Wrap your app once, near the top. */
export function MultivrsProvider(props: MultivrsProviderProps) {
  // Created once; the options are read when the app starts.
  const [source] = useState(() => {
    if (typeof window === "undefined")
      return new ServerSession({ basePath: props.basePath, initial: props.initialSession });
    const made = sessionFrom(props);
    made.language = props.language || document.documentElement.lang || "en";
    return made;
  });
  useEffect(() => {
    // A failed check leaves the state loading; getToken() asks again.
    void source.load().catch(() => undefined);
  }, [source]);
  useEffect(() => joinFromLink(source), [source]);
  return (
    <SourceProvider
      appearance={props.appearance}
      data={props.data}
      language={props.language}
      localization={props.localization}
      source={source}
    >
      {props.children}
    </SourceProvider>
  );
}

/** The same for a session that's made and loaded already, as other frameworks' SDKs do. */
export function SourceProvider({
  appearance,
  children,
  data,
  language,
  localization,
  source,
}: {
  appearance?: Appearance;
  children?: ReactNode;
  data?: Omit<DataOptions, "token">;
  language?: string;
  localization?: Words;
  source: SessionSource;
}) {
  const [translated, setTranslated] = useState<Words>({});
  useEffect(() => {
    source.language = language || document.documentElement.lang || "en";
    // The words are written in English, so only another language needs any.
    if (!source.language || /^en\b/i.test(source.language)) return setTranslated({});
    let gone = false;
    source.phrases().then(
      (found) => !gone && setTranslated(found),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [source, language]);
  const words = { ...translated, ...localization };
  return (
    <Context.Provider value={{ source, data, words }}>
      <AppearanceProvider appearance={appearance}>{children}</AppearanceProvider>
    </Context.Provider>
  );
}

export function useMultivrs(): Multivrs {
  const value = useContext(Context);
  if (!value) {
    throw new Error(
      'Multivrs: wrap your app in <MultivrsProvider>. If it already is, put the provider in a file that starts with "use client".',
    );
  }
  return value;
}

/** The session, re-rendering when it changes. */
export function useSessionState(): SessionState {
  const { source } = useMultivrs();
  return useSyncExternalStore(source.subscribe, source.state, source.state);
}
