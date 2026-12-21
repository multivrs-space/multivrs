# Fonts

Load Google Fonts with `swift-rust/font/google`. Each font becomes a CSS variable you can use anywhere in your styles.

## What's inside

- `src/app/layout.tsx`: loads Geist and Geist Mono and adds their variables to `<html>`
- `src/app/globals.css`: uses `var(--font-geist)` and `var(--font-geist-mono)`

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/fonts my-app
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
