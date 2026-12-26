// The esbuild options for main.js, shared by esbuild.config.mjs and test/bundle.test.ts.
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { lookbehindFree } from "./lookbehind-free.mjs";

const here = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));

/**
 * @param {boolean} production
 * @returns {import("esbuild").BuildOptions & { outfile: string }}
 */
export function buildOptions(production) {
	return {
		entryPoints: [here("src/main.ts")],
		tsconfig: here("tsconfig.json"),
		bundle: true,
		external: [
			"obsidian",
			"electron",
			"@codemirror/autocomplete",
			"@codemirror/collab",
			"@codemirror/commands",
			"@codemirror/language",
			"@codemirror/lint",
			"@codemirror/search",
			"@codemirror/state",
			"@codemirror/view",
			"@lezer/common",
			"@lezer/highlight",
			"@lezer/lr",
			...builtinModules,
			...builtinModules.map((m) => `node:${m}`),
		],
		format: "cjs",
		target: "es2020",
		logLevel: "info",
		sourcemap: production ? false : "inline",
		treeShaking: true,
		minify: false,
		outfile: here("main.js"),
		// dosyadev's camelToSnake uses a lookbehind; we rewrite it at build time until dosya-js drops it.
		plugins: [lookbehindFree()],
	};
}
