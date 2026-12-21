# Routing

How swift-rust turns folders into pages: layouts, dynamic and catch-all routes, route groups, and the not-found page.

## What's inside

- `src/app/blog/layout.tsx`: a layout shared by every page under /blog
- `src/app/blog/[slug]/page.tsx`: a dynamic route, built ahead of time for each post with `generateStaticParams`
- `src/app/docs/[...slug]/page.tsx`: a catch-all route
- `src/app/(marketing)/pricing/page.tsx`: a route group: the folder name in parentheses stays out of the URL
- `src/app/not-found.tsx`: the 404 page, also shown by `notFound()`

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/routing my-app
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
