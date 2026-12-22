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
import { joinFromLink } from "./organizations";
import {
  BrowserSession,
  type BrowserSessionOptions,
  ServerSession,
  type ServerSessionOptions,
  type SessionSource,
  type SessionState,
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
   * Browser-only apps: your page with `<SignIn />` on it, such as `/sign-in`.
   * An app with a server sets it there, as MULTIVRS_AUTH_SIGN_IN_URL.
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

function sourceFor(props: MultivrsProviderProps): SessionSource {
  if (props.issuer || props.clientId) {
    if (!props.issuer || !props.clientId)
      throw new Error("Multivrs: give MultivrsProvider both issuer and clientId, or neither.");
    const options: BrowserSessionOptions = {
      issuer: props.issuer,
      clientId: props.clientId,
      redirectUri: props.redirectUri,
      signInUrl: props.signInUrl,
      signUpUrl: props.signUpUrl,
    };
    return new BrowserSession(options);
  }
  return new ServerSession({ basePath: props.basePath, initial: props.initialSession });
}

/** Wrap your app once, near the top. */
export function MultivrsProvider(props: MultivrsProviderProps) {
  // Created once; the options are read when the app starts.
  const [source] = useState(() => {
    if (typeof window === "undefined")
      return new ServerSession({ basePath: props.basePath, initial: props.initialSession });
    const made = sourceFor(props);
    made.language = props.language || document.documentElement.lang || "en";
    return made;
  });
  const [translated, setTranslated] = useState<Words>({});
  useEffect(() => {
    source.language = props.language || document.documentElement.lang || "en";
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
  }, [source, props.language]);
  useEffect(() => {
    // A failed check leaves the state loading; getToken() asks again.
    void source.load().catch(() => undefined);
  }, [source]);
  useEffect(() => joinFromLink(source), [source]);
  const words = { ...translated, ...props.localization };
  return (
    <Context.Provider value={{ source, data: props.data, words }}>
      {props.children}
    </Context.Provider>
  );
}

export function useMultivrs(): Multivrs {
  const value = useContext(Context);
  if (!value) throw new Error("Multivrs: wrap your app in <MultivrsProvider>.");
  return value;
}

/** The session, re-rendering when it changes. */
export function useSessionState(): SessionState {
  const { source } = useMultivrs();
  return useSyncExternalStore(source.subscribe, source.state, source.state);
}
