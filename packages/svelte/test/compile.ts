// Compiles .svelte files and rune modules for tests, as an app's bundler does.
import { plugin } from "bun";
import { compile, compileModule } from "svelte/compiler";

const typescript = new Bun.Transpiler({ loader: "ts", target: "browser" });

export function compileSvelte(generate: "client" | "server") {
  plugin({
    name: "svelte",
    setup(build) {
      build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
        const source = await Bun.file(path).text();
        const { js } = compile(source, { css: "injected", filename: path, generate });
        return { contents: js.code, loader: "js" };
      });
      build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
        const source = typescript.transformSync(await Bun.file(path).text());
        const { js } = compileModule(source, { filename: path, generate });
        return { contents: js.code, loader: "js" };
      });
    },
  });
}
