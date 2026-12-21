# Forms

Handle a form on the server with `action.ts`. When the page's form is posted, the action runs first, then the page renders with its result from `useActionData()`. It works without any JavaScript in the browser.

## What's inside

- `src/app/action.ts`: reads the posted form, checks it, saves the note, and returns an error or what was added
- `src/app/page.tsx`: a plain `<form method="post">`, and the action's result from `useActionData<typeof action>()`
- `src/lib/notes.ts`: an in-memory list standing in for your database

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/forms my-app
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
