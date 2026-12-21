# Hello, world

The smallest swift-rust app: one layout and one page.

## What's inside

- `src/app/layout.tsx`: the root layout, which wraps every page
- `src/app/page.tsx`: the home page at `/`

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/hello-world my-app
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
