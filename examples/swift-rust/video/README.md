# Video

`<Video>` plays a file from your site, or a YouTube or Vimeo link, with one component. YouTube links use the privacy-enhanced youtube-nocookie.com player.

## What's inside

- `src/app/page.tsx`: a YouTube video. Swap `src` for `/your-video.mp4` to play a file from `public/`

## Run it

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/video my-app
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
