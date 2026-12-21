# Guards

A `guard.ts` decides who may open a route, before its loader and page run. It can redirect, answer 401 or 403, or pass data on to the loader through `locals`. Guards are opt-in: a page enables its folder's guard with a `"use guard"` line.

## What's inside

- `src/app/account/guard.ts`: sends signed-out people to sign in, and hands the user to the loader
- `src/app/admin/guard.ts`: answers 403 to anyone who isn't an admin
- `src/app/account/page.tsx`: turns the guard on with `"use guard"`
- `src/lib/session.ts`: a pretend session lookup; swap in your database or Multivrs Auth

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/guard my-app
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
