# Metadata

Set each page's title, description and social cards with a `metadata` export, or work them out from the page's data with `generateMetadata()`. `robots.ts` and `sitemap.ts` produce `/robots.txt` and `/sitemap.xml`.

## What's inside

- `src/app/layout.tsx`: the site name, a title template (`%s · Acme`) and the base address for relative links
- `src/app/page.tsx`: a page title and social card
- `src/app/products/[slug]/page.tsx`: metadata from each product with `generateMetadata()`
- `public/og.jpg`: the home page's social card image
- `src/app/robots.ts`: `/robots.txt`
- `src/app/sitemap.ts`: `/sitemap.xml`, listing every product

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/metadata my-app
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
