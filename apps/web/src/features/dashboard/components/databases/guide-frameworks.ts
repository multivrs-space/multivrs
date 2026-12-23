/** What the guides write code for, and how its pages are made. */
export interface GuideFramework {
  name: string;
  /** Its own package. */
  sdk: string;
  kind: "react" | "vue" | "svelte" | "angular" | "server";
  /** The folder its components are in. */
  components: string;
  /** From there to the top of the project. */
  up: string;
}

const made = (
  kind: GuideFramework["kind"],
  name: string,
  sdk: string,
  components = "",
  up = "",
): GuideFramework => ({
  components,
  kind,
  name,
  sdk: `@multivrs/${sdk}`,
  up,
});

export const FRAMEWORKS: GuideFramework[] = [
  made("react", "swift-rust", "swift-rust", "src/components/", "../../"),
  made("react", "Next.js", "nextjs", "components/", "../"),
  made("react", "React", "react", "src/components/", "../../"),
  made("react", "React Router", "react-router", "app/components/", "../../"),
  made(
    "react",
    "TanStack Start",
    "tanstack-start",
    "src/components/",
    "../../",
  ),
  made("vue", "Vue", "vue", "src/components/", "../../"),
  made("vue", "Nuxt", "nuxt", "app/components/", "../../"),
  made("svelte", "Svelte", "svelte", "src/lib/", "../../"),
  made("svelte", "SvelteKit", "sveltekit", "src/lib/", "../../"),
  made("angular", "Angular", "angular", "src/app/", "../../"),
  made("server", "Astro", "astro"),
  made("server", "Express", "express"),
  made("server", "Hono", "hono"),
  made("server", "Fastify", "fastify"),
  made("server", "Elysia", "elysia"),
];

/** The languages, and how each gets the client called `data`. */
export const LANGUAGES = {
  Python: {
    file: "app.py",
    install: "pip install multivrs",
    start: `from multivrs import Multivrs

data = Multivrs().data`,
  },
  Go: {
    file: "main.go",
    install: "go get github.com/multivrs-space/multivrs/sdks/go",
    start: `client := multivrs.New(multivrs.Config{})`,
  },
  Ruby: {
    file: "app.rb",
    install: "bundle add multivrs",
    start: `data = Multivrs.new.data`,
  },
  PHP: {
    file: "index.php",
    install: "composer require multivrs/multivrs",
    start: `$data = (new Multivrs\\Multivrs())->data;`,
  },
  ".NET": {
    file: "Program.cs",
    install: "dotnet add package Multivrs",
    start: `var data = new MultivrsClient().Data;`,
  },
  Java: {
    file: "App.java",
    install: 'implementation("space.multivrs:multivrs:0.1.0")',
    start: `var data = new Multivrs().data();`,
  },
  Rust: {
    file: "src/main.rs",
    install: "cargo add multivrs",
    start: `let data = Multivrs::new().data()?;`,
  },
} as const;

export type GuideLanguage = keyof typeof LANGUAGES;
