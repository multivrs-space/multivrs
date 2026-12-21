# Multivrs Auth

Sign-up, sign-in, a protected dashboard and sign-out with `@multivrs/swift-rust`. People sign in on pages hosted by Multivrs Auth, then come back to your app.

## What's inside

- `src/proxy.ts`: keeps sign-ins fresh and protects `/dashboard`
- `src/app/api/auth/[action]/route.ts`: the sign-in, sign-up and sign-out addresses
- `src/app/page.tsx`: checks who is signed in with `auth()`
- `src/app/dashboard/page.tsx`: reads their profile on the server with `currentUser()`
- `src/app/dashboard/greeting.tsx`: reads it in the browser with `useUser()`

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/auth my-app
cd my-app
bun install
cp .env.example .env.local
```

In the Multivrs dashboard, create an Auth app and copy the values on its Connect page into `.env.local`. Then start the app:

```bash
bun dev
```

Open http://localhost:3210 and create an account. It shows under Users in the dashboard.

## Deploy to Multivrs

```bash
bunx @multivrs/cli login --token <your token>
bunx @multivrs/cli deploy --prod
```

Make a token in the Multivrs dashboard under Account settings → Authentication → Developer tokens.

Before people can sign in to the deployed app, switch your Auth app to Production, then:

1. Under Keys and URLs, add `https://<your site>/api/auth/callback` to Redirect URLs.
2. Set the three values from `.env.example` as your project's environment variables, using the Production ones.

The [Quickstart](https://multivrs.space/docs/swift-rust/auth/quickstart) explains each step.
