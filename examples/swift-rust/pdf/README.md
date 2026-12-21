# PDF

Show a PDF inside a page with `<Pdf>`, with page controls.

## What's inside

- `src/app/invoice-viewer.tsx`: the `<Pdf>` viewer. It draws pages with PDF.js in the browser, so it is a `"use client"` island
- `src/app/page.tsx`: the page that shows the viewer
- `public/invoice.pdf`: a two-page sample PDF

`package.json` pins `pdfjs-dist` to 6.4.299 with `overrides`, the version of the PDF.js worker the viewer loads. Its source takes `{ url }`, not a plain string.

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/pdf my-app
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
