# swift-rust examples

Small apps that each show one feature. Each runs on its own: copy one, install, and run it.

```bash
bunx degit multivrs-space/multivrs/examples/swift-rust/<example> my-app
cd my-app
bun install
bun dev
```

| Example | What it shows |
| --- | --- |
| [hello-world](./hello-world) | The smallest app: one layout and one page |
| [routing](./routing) | Layouts, dynamic and catch-all routes, route groups, the not-found page |
| [loaders](./loaders) | Loading a page's data on the server with `loader.ts` |
| [forms](./forms) | Handling a posted form with `action.ts`, without JavaScript in the browser |
| [api-routes](./api-routes) | `route.ts` handlers for each HTTP method |
| [guard](./guard) | Deciding who may open a route with `guard.ts` |
| [proxy](./proxy) | Redirecting before a page renders with `src/proxy.ts` |
| [client-components](./client-components) | `"use client"` islands with state and effects |
| [caching](./caching) | `cache()` with tags, and `revalidateTag()` |
| [metadata](./metadata) | Titles, social cards, `robots.txt` and `sitemap.xml` |
| [image](./image) | `<Image>` with responsive markup and a blur placeholder |
| [fonts](./fonts) | Google Fonts as CSS variables |
| [pdf](./pdf) | Showing a PDF in the page with `<Pdf>` |
| [video](./video) | `<Video>` for files, YouTube and Vimeo |
| [tailwind](./tailwind) | Tailwind CSS v4 through PostCSS |
| [auth](./auth) | Sign-in, a protected page and sign-out with Multivrs Auth |

Every example deploys to Multivrs with `bunx @multivrs/cli deploy --prod`.
