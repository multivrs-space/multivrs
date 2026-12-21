# API routes

A `route.ts` file answers HTTP requests at its folder's path. Export a function per method: `GET`, `POST`, `PATCH`, `DELETE` and so on. Each gets the request, the route's `params`, and the request `body`, already parsed from JSON.

## What's inside

- `src/app/api/todos/route.ts`: lists todos and creates them
- `src/app/api/todos/[id]/route.ts`: reads, updates and deletes one todo, using the `id` param
- `src/app/hello.txt/route.ts`: answers with plain text instead of JSON

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/api-routes my-app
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
