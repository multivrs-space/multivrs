"use client";

import { useState } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveSquareTerminal } from "@/components/icons/animated";
import { CodeBlock } from "@/features/dashboard/components/CodeBlock";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { AUTH_KEY_PREFIX } from "./auth-keys";

type Step = "env" | "route" | "signIn" | "proxy" | "page";
type Framework = "swift-rust" | "nextjs";

interface Guide {
  name: string;
  /** What to install. */
  install: string;
  steps: Record<Exclude<Step, "env">, { file: string; code: string }>;
}

const GUIDES: Record<Framework, Guide> = {
  "swift-rust": {
    name: "swift-rust",
    install: "bun add @multivrs/swift-rust",
    steps: {
      route: {
        file: "src/app/api/auth/[action]/route.ts",
        code: `export { GET, POST } from "@multivrs/swift-rust/handlers";`,
      },
      signIn: {
        file: "src/app/sign-in/page.tsx",
        code: `"use client";

import { MultivrsProvider, SignIn } from "@multivrs/swift-rust";

export default function SignInPage() {
  return (
    <MultivrsProvider>
      <SignIn appearance={{ page: { layout: "split" } }} />
    </MultivrsProvider>
  );
}`,
      },
      proxy: {
        file: "src/proxy.ts",
        code: `import { multivrsProxy } from "@multivrs/swift-rust";

// Sends signed-out people to sign in, and keeps sessions fresh.
export default multivrsProxy({ protect: ["/dashboard"] });`,
      },
      page: {
        file: "src/app/dashboard/page.tsx",
        code: `'use bun';

import { currentUser } from "@multivrs/swift-rust";

export default async function Dashboard() {
  const user = await currentUser();
  return <p>Signed in as {user?.email}</p>;
}`,
      },
    },
  },
  nextjs: {
    name: "Next.js",
    install: "bun add @multivrs/nextjs",
    steps: {
      route: {
        file: "app/api/auth/[...auth]/route.ts",
        code: `import { multivrsAuth } from "@multivrs/nextjs";

export const { GET, POST } = multivrsAuth().handlers;`,
      },
      signIn: {
        file: "app/sign-in/page.tsx",
        code: `"use client";

import { MultivrsProvider, SignIn } from "@multivrs/nextjs";

export default function SignInPage() {
  return (
    <MultivrsProvider>
      <SignIn appearance={{ page: { layout: "split" } }} />
    </MultivrsProvider>
  );
}`,
      },
      proxy: {
        file: "proxy.ts",
        code: `import { multivrsAuth } from "@multivrs/nextjs";
import type { NextRequest } from "next/server";

const auth = multivrsAuth({ protect: ["/dashboard"] });

// Sends signed-out people to sign in, and keeps sessions fresh.
export default function proxy(request: NextRequest) {
  return auth.proxy(request);
}

export const config = { matcher: ["/((?!_next|favicon.ico).*)"] };`,
      },
      page: {
        file: "app/dashboard/page.tsx",
        code: `import { multivrsAuth } from "@multivrs/nextjs";

const { currentUser } = multivrsAuth();

export default async function Dashboard() {
  const user = await currentUser();
  return <p>Signed in as {user?.email}</p>;
}`,
      },
    },
  },
};

/** The files that connect a swift-rust or Next.js app. */
export function AuthQuickStart({
  app,
  href,
}: {
  app: AuthAppDetail;
  href: string;
}) {
  const [framework, setFramework] = useState<Framework>("swift-rust");
  const [step, setStep] = useState<Step>("env");
  const guide = GUIDES[framework];
  const { file, code } =
    step === "env"
      ? {
          file: ".env.local",
          code: `MULTIVRS_AUTH_ISSUER=${app.issuer}\nMULTIVRS_AUTH_CLIENT_ID=${app.id}\nMULTIVRS_AUTH_SECRET_KEY=${AUTH_KEY_PREFIX[app.environment]}…`,
        }
      : guide.steps[step];
  return (
    <DashCard>
      <DashCardHeader
        action={
          <SegmentedControl
            aria-label="Step"
            className="max-w-full overflow-x-auto"
            onChange={setStep}
            options={[
              { label: "1. Variables", value: "env" },
              { label: "2. Route", value: "route" },
              { label: "3. Sign-in page", value: "signIn" },
              { label: "4. Proxy", value: "proxy" },
              { label: "5. Page", value: "page" },
            ]}
            value={step}
          />
        }
        className="flex-wrap"
        description="Five small files. People sign in on your own site, wherever you deploy it."
        icon={LiveSquareTerminal}
        title={`Connect a ${guide.name} app`}
      />
      <div className="px-5 pt-4">
        <SegmentedControl
          aria-label="Framework"
          onChange={setFramework}
          options={[
            { label: "swift-rust", value: "swift-rust" },
            { label: "Next.js", value: "nextjs" },
          ]}
          value={framework}
        />
      </div>
      <CodeBlock className="m-5 mt-4" code={code} file={file} />
      <p className="px-5 pb-5 text-[12.5px] leading-relaxed text-muted-foreground">
        Install it with{" "}
        <code className="font-geist-mono text-foreground">{guide.install}</code>
        . The secret key was shown when the app was created; make another under{" "}
        <a
          className="text-foreground underline underline-offset-4"
          href={`${href}?view=connect`}
        >
          Keys and URLs
        </a>
        , where you also list the addresses people may return to.
      </p>
    </DashCard>
  );
}
