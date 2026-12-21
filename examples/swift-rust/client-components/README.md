# Client components

Pages render on the server and send plain HTML. A file that starts with `"use client"` becomes an island: it renders on the server too, then its JavaScript loads in the browser so it can use state and effects.

## What's inside

- `src/app/counter.tsx`: an island with `useState`
- `src/app/clock.tsx`: an island with `useEffect` that starts from a value the server passed in
- `src/app/page.tsx`: a server component that renders both islands

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/client-components my-app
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
