"use client";

import { type Appearance, SignIn } from "@multivrs/react";
import { SourceProvider } from "@multivrs/react/source";
import {
  type ComponentProps,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

type SessionSource = ComponentProps<typeof SourceProvider>["source"];
export type FormOptions = Awaited<ReturnType<SessionSource["form"]["options"]>>;

const SCREENS = {
  desktop: { height: 800, width: 1180 },
  phone: { height: 780, width: 390 },
};
export type PreviewScreen = keyof typeof SCREENS;

const NOBODY: ReturnType<SessionSource["state"]> = {
  actor: null,
  error: null,
  isGuest: false,
  isLoaded: true,
  isSignedIn: false,
  organization: null,
  sessionId: null,
  user: null,
  userId: null,
};
const never = () => new Promise<never>(() => undefined);

/** A session that knows what the form should offer, and does nothing. */
function still(options: FormOptions): SessionSource {
  return {
    account: never,
    accounts: async () => [],
    form: { options: async () => options, provider: never, step: never },
    getToken: async () => null,
    language: "en",
    load: async () => undefined,
    openAccount: never,
    phrases: async () => ({}),
    signIn: never,
    signOut: never,
    state: () => NOBODY,
    subscribe: () => () => undefined,
    switchTo: never,
    update: never,
  };
}

// The page it stands on: no styles of the dashboard's, and shadcn/ui's own
// colours for the theme that borrows them.
const PAGE = `
html { color-scheme: light; }
html.dark { color-scheme: dark; }
body {
  margin: 0; min-height: 100vh; font-family: ui-sans-serif, system-ui, sans-serif;
  background: light-dark(#f6f6f7, #0b0b0d);
  --radius: 0.625rem; --primary: light-dark(#171717, #e5e5e5);
  --primary-foreground: light-dark(#fafafa, #171717); --card: light-dark(#ffffff, #171717);
  --card-foreground: light-dark(#0a0a0a, #fafafa); --background: light-dark(#ffffff, #0a0a0a);
  --muted-foreground: light-dark(#737373, #a1a1a1); --border: light-dark(#e5e5e5, #2e2e2e);
  --destructive: light-dark(#e7000b, #ff6467);
}
.alone { box-sizing: border-box; display: grid; align-items: center; min-height: 100vh; padding: 32px 20px; }
`;

/**
 * The real `<SignIn />`, in a page of its own the size of a screen, so what's
 * here is what an app shows. Nothing in it can be pressed.
 */
export function AuthSignInFrame({
  appearance,
  options,
  screen,
  dark,
  title,
}: {
  appearance: Appearance;
  options: FormOptions;
  screen: PreviewScreen;
  dark: boolean;
  title: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState(0);
  const { height, width } = SCREENS[screen];
  // The form asks once, so what it's told settles before it starts over.
  const wanted = JSON.stringify(options);
  const [told, setTold] = useState(wanted);
  useEffect(() => {
    const later = setTimeout(() => setTold(wanted), 250);
    return () => clearTimeout(later);
  }, [wanted]);
  const source = useMemo(() => still(JSON.parse(told)), [told]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const watch = new ResizeObserver(([entry]) =>
      setRoom(entry?.contentRect.width ?? 0),
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    body?.ownerDocument.documentElement.classList.toggle("dark", dark);
  }, [body, dark]);

  // A phone is shown no larger than it is.
  const shown = Math.min(room, screen === "phone" ? 300 : width);
  const scale = shown / width;
  return (
    <div
      className="grid justify-items-center overflow-hidden rounded-tile border border-hairline"
      ref={box}
    >
      <div
        className="overflow-hidden"
        style={{ height: height * scale, width: shown }}
      >
        {/* Its load would be missed if the server had drawn it. */}
        {room ? (
          <iframe
            className="origin-top-left border-0"
            inert
            onLoad={(event) =>
              setBody(event.currentTarget.contentDocument?.body ?? null)
            }
            srcDoc={`<!doctype html><html lang="en"><head><style>${PAGE}</style></head><body></body></html>`}
            style={{ height, transform: `scale(${scale})`, width }}
            tabIndex={-1}
            title={title}
          />
        ) : null}
      </div>
      {body
        ? createPortal(
            <SourceProvider
              appearance={appearance}
              key={told}
              language="en"
              source={source}
            >
              {appearance.page ? (
                <SignIn />
              ) : (
                <div className="alone">
                  <SignIn />
                </div>
              )}
            </SourceProvider>,
            body,
          )
        : null}
    </div>
  );
}
