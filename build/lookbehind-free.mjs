// WebKit before iOS 16.4 cannot parse regex lookbehind: one in main.js and the whole plugin
// fails to load on those iPhones and iPads. dosyadev's camelToSnake uses a lookbehind; we
// rewrite it at build time until dosya-js drops it. Each rewrite is an exact text match, and a
// missing match fails the build, so an SDK update cannot bring a lookbehind back unnoticed.
import { readFile } from "node:fs/promises";

/** Exact rewrites of the SDK's dist files, each to an equivalent lookbehind-free form. */
export const SDK_REWRITES = [
	{
		// camelToSnake: "_" before digits that sit between two lowercase letters ("a1b" → "a_1b").
		// Capturing the letter instead of looking behind it gives the same output: the lookahead
		// still leaves the next letter free to start the following match ("a1b2c" → "a_1b_2c").
		find: '.replace(/(?<=[a-z])(\\d+)(?=[a-z])/g, "_$1")',
		replace: '.replace(/([a-z])(\\d+)(?=[a-z])/g, "$1_$2")',
	},
];

/** Every regex lookbehind opener in `text`. */
export function findLookbehinds(text) {
	return text.match(/\(\?<[=!]/g) ?? [];
}

/** The SDK file's text with every rewrite applied; throws when one does not match or a lookbehind is left. */
export function rewriteSdkSource(path, text) {
	let out = text;
	for (const r of SDK_REWRITES) {
		if (!out.includes(r.find)) {
			throw new Error(
				`dosyadev changed: ${path} no longer contains ${r.find}. Check the SDK for regex lookbehind ` +
					"(it breaks the plugin on iOS < 16.4) and update build/lookbehind-free.mjs.",
			);
		}
		out = out.split(r.find).join(r.replace);
	}
	const left = findLookbehinds(out);
	if (left.length > 0) {
		throw new Error(`dosyadev: ${path} still has ${left.length} regex lookbehind(s) (breaks iOS < 16.4); add a rewrite in build/lookbehind-free.mjs.`);
	}
	return out;
}

/** esbuild plugin: rewrites the SDK's dist files as they are loaded. */
export function lookbehindFree() {
	return {
		name: "dosyadev-lookbehind-free",
		setup(build) {
			let sdkLoaded = false;
			let rewritten = false;
			build.onStart(() => {
				sdkLoaded = false;
				rewritten = false;
			});
			build.onLoad({ filter: /[\\/]node_modules[\\/]dosyadev[\\/]dist[\\/].*\.c?js$/ }, async (args) => {
				sdkLoaded = true;
				const text = await readFile(args.path, "utf8");
				// Only the files that carry the regex need it; any other SDK file must stay lookbehind-free.
				if (!SDK_REWRITES.some((r) => text.includes(r.find)) && findLookbehinds(text).length === 0) return undefined;
				rewritten = true;
				return { contents: rewriteSdkSource(args.path, text), loader: "js" };
			});
			// The SDK was bundled but the text we rewrite was nowhere: it changed, so fail and make
			// someone look (drop the rewrite if dosya-js has removed the lookbehind).
			build.onEnd(() => {
				if (sdkLoaded && !rewritten) {
					throw new Error(
						"dosyadev changed: the camelToSnake text build/lookbehind-free.mjs rewrites was not found. Check the SDK " +
							"for regex lookbehind (breaks iOS < 16.4) and update or drop the rewrite.",
					);
				}
			});
		},
	};
}
