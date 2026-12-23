import { compileSvelte } from "./compile";

compileSvelte("server");
const { render } = await import("svelte/server");
const { default: Page } = await import("./Page.svelte" as string);
const signedIn = { actor: null, isGuest: false, organization: null, sessionId: "s", userId: "u" };
const pages = [];
for (const initialSession of [null, signedIn]) {
  pages.push((await render(Page, { props: { options: { initialSession } } })).body);
}
process.stdout.write(pages.join("\n---\n"));
