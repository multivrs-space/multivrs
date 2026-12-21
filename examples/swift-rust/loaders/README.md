# Loaders

Load a page's data on the server with `loader.ts`, then read it in the page with `useLoaderData()`. The loader sees the URL, its params and search params, cookies and headers.

## What's inside

- `src/app/loader.ts`: loads and filters the book list, reading `?q=` from the URL
- `src/app/page.tsx`: reads the loader's result with `useLoaderData<typeof loader>()`, fully typed
- `src/app/books/[id]/loader.ts`: reads the `id` param and calls `notFound()` for unknown books

Pages that read request data start with `"use bun"`, so they render for each request instead of once at build time.

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/loaders my-app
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
