# Proxy

`src/proxy.ts` runs before a page renders. Use it for quick decisions that need no data, like sending visitors to the right version of a page. Here it sends `/` to `/en` or `/fr`.

## What's inside

- `src/proxy.ts`: picks the language from a saved cookie or the browser's `Accept-Language`, and redirects. Its `matcher` limits it to the home page
- `src/app/[lang]/page.tsx`: the English and French home pages
- `src/app/language/route.ts`: saves the language someone switches to

A proxy only runs for addresses that have a page, so `src/app/page.tsx` must exist for `/` even though visitors never see it. It starts with `"use bun"` so it renders per request: a page built ahead of time doesn't run the proxy for each visitor.

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/proxy my-app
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
