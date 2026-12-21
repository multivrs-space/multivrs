# Caching

Wrap a slow function in `cache()` and swift-rust keeps its result. Give it tags, then call `revalidateTag()` when the data changes to fetch it again.

## What's inside

- `src/lib/rates.ts`: a slow function wrapped in `cache()` with the tag `rates`
- `src/app/loader.ts`: calls it on every request, getting the cached value
- `src/app/api/revalidate/route.ts`: calls `revalidateTag("rates")` so the next request fetches again

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/caching my-app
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
