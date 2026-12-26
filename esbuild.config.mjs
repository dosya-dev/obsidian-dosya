import esbuild from "esbuild";
import { readFile } from "node:fs/promises";
import { buildOptions } from "./build/options.mjs";
import { findLookbehinds } from "./build/lookbehind-free.mjs";

// dosyadev's camelToSnake uses a lookbehind; we rewrite it at build time until dosya-js drops it
// (build/lookbehind-free.mjs). WebKit before iOS 16.4 cannot load a bundle with one.
const production = process.argv[2] === "production";

const context = await esbuild.context(buildOptions(production));

if (production) {
	await context.rebuild();
	await context.dispose();
	const opts = buildOptions(production);
	const found = findLookbehinds(await readFile(opts.outfile, "utf8"));
	if (found.length > 0) {
		console.error(`main.js has ${found.length} regex lookbehind(s); the plugin would not load on iOS < 16.4.`);
		process.exit(1);
	}
} else {
	await context.watch();
}
