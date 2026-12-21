# Tailwind CSS

Style a swift-rust app with Tailwind CSS v4 through PostCSS.

## What's inside

- `postcss.config.mjs`: turns on the Tailwind PostCSS plugin
- `src/app/globals.css`: `@import "tailwindcss";`
- `src/app/page.tsx`: a page styled with utility classes

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/tailwind my-app
cd my-app
bun install
bun dev
```

Then open http://localhost:3210.

## Deploy to Multivrs

```bash
bunx @multivrs/cli login --token <your token>
bunx @multivrs/cli deploy --prod
```

Make a token in the Multivrs dashboard under Account settings → Authentication → Developer tokens. The CLI builds the app and deploys it.
