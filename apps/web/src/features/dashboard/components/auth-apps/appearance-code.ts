import type { Appearance } from "@multivrs/react";
import type { AuthLayout } from "@/features/dashboard/types/auth-app.types";
import { FRAMEWORKS } from "../databases/guide-frameworks";

export type PreviewLook = {
  theme: NonNullable<Appearance["theme"]>;
  /** `none`: only the form, for a page they lay out themselves. */
  layout: AuthLayout | "none";
  buttons: "rows" | "columns" | "icons";
  image: string;
  headline: string;
  tagline: string;
};

/** What they picked, with everything that's the default left out. */
export function appearanceOf(look: PreviewLook): Appearance {
  const { theme, layout, buttons } = look;
  const said = (text: string) => text.trim() || undefined;
  return {
    ...(theme !== "default" && { theme }),
    ...(buttons !== "rows" && { providers: { style: buttons } }),
    ...(layout !== "none" && {
      page: {
        layout,
        ...(layout !== "centered" &&
          said(look.image) && { image: said(look.image) }),
        ...(layout === "split" && {
          ...(said(look.headline) && { headline: said(look.headline) }),
          ...(said(look.tagline) && { tagline: said(look.tagline) }),
        }),
      },
    }),
  };
}

/** An object as somebody would write it. */
function written(value: unknown, indent: string): string {
  if (typeof value !== "object" || !value) return JSON.stringify(value);
  const entries = Object.entries(value);
  if (!entries.length) return "{}";
  const inner = `${indent}  `;
  const lines = entries.map(
    ([key, one]) => `${inner}${key}: ${written(one, inner)},\n`,
  );
  return `{\n${lines.join("")}${indent}}`;
}

/** The file each framework's provider is in. */
const REACT_FILES: Record<string, string> = {
  "swift-rust": "src/app/layout.tsx",
  "Next.js": "app/layout.tsx",
  React: "src/main.tsx",
  "React Router": "app/root.tsx",
  "TanStack Start": "src/routes/__root.tsx",
};

export const APPEARANCE_FRAMEWORKS = [
  ...FRAMEWORKS.filter(({ kind }) => kind !== "server").map(({ name }) => name),
  "Astro",
  "JavaScript",
];

/** Where this look goes in a project, and the code for it. */
export function appearanceCode(
  framework: string,
  look: Appearance,
): { file: string; code: string } {
  const found = FRAMEWORKS.find(({ name }) => name === framework);
  const option = `{\n  appearance: ${written(look, "  ")},\n}`;
  if (found?.kind === "react") {
    return {
      code: `import { MultivrsProvider } from "${found.sdk}";

// Once, around your whole app.
<MultivrsProvider
  appearance={${written(look, "  ")}}
>
  {${framework === "swift-rust" || framework === "Next.js" ? "children" : "/* your app */"}}
</MultivrsProvider>`,
      file: REACT_FILES[framework] ?? "src/main.tsx",
    };
  }
  if (framework === "Nuxt") {
    return {
      code: `export default defineNuxtConfig({
  modules: ["@multivrs/nuxt"],
  multivrs: {
    appearance: ${written(look, "    ")},
  },
});`,
      file: "nuxt.config.ts",
    };
  }
  if (found?.kind === "vue") {
    return {
      code: `import { createMultivrs } from "@multivrs/vue";

app.use(createMultivrs(${option}));`,
      file: "src/main.ts",
    };
  }
  if (found?.kind === "svelte") {
    const indented = option.replaceAll("\n", "\n  ");
    return {
      code: `<script>
  import { provideMultivrs } from "${found.sdk}";

  provideMultivrs(${indented});
</script>`,
      file:
        framework === "SvelteKit"
          ? "src/routes/+layout.svelte"
          : "src/App.svelte",
    };
  }
  if (found?.kind === "angular") {
    return {
      code: `import { provideMultivrs } from "@multivrs/angular";

// Among the providers of bootstrapApplication.
provideMultivrs(${option})`,
      file: "src/main.ts",
    };
  }
  return {
    code: `import { createMultivrs } from "@multivrs/${framework === "Astro" ? "astro" : "js"}";

export const multivrs = createMultivrs(${option});`,
    file: "src/multivrs.ts",
  };
}
