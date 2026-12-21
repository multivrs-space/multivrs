# Image

`<Image>` writes responsive image markup (`srcset` and `sizes`) from one source file, loads images early or lazily, and shows a blurred preview while the image loads.

## What's inside

- `src/app/page.tsx`: an `<Image>` with `sizes`, a blur placeholder and `priority` for an image at the top of the page
- `src/lib/blur.ts`: the blur placeholder: a tiny copy of the image as a data URL
- `public/landscape.jpg`: the source image

To show images from another site, list its domain under `image.domains` in `swift-rust.config.json`.

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/image my-app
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
