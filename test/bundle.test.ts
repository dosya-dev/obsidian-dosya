// The built plugin must load on iOS before 16.4, whose WebKit cannot parse regex lookbehind.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { describe, expect, it } from "vitest";
import { buildOptions } from "../build/options.mjs";
import { findLookbehinds, lookbehindFree, rewriteSdkSource } from "../build/lookbehind-free.mjs";

const sdkFile = fileURLToPath(new URL("../node_modules/dosyadev/dist/index.js", import.meta.url));

/** The SDK's `camelToSnake`, compiled from the given source text. */
function camelToSnakeFrom(src: string): (s: string) => string {
	const m = /function camelToSnake\(str\) \{[\s\S]*?\n\}/.exec(src);
	if (!m) throw new Error("camelToSnake not found in the SDK source");
	return new Function(`${m[0]}; return camelToSnake;`)() as (s: string) => string;
}

describe("dosyadev lookbehind rewrite", () => {
	const original = readFileSync(sdkFile, "utf8");
	const rewritten = rewriteSdkSource(sdkFile, original);

	it("leaves no lookbehind in the SDK source it bundles", () => {
		expect(findLookbehinds(original).length).toBeGreaterThan(0);
		expect(findLookbehinds(rewritten)).toEqual([]);
	});

	it("camelToSnake gives the same output before and after", () => {
		const before = camelToSnakeFrom(original);
		const after = camelToSnakeFrom(rewritten);
		const inputs = ["fileId", "file2Id", "s3Bucket", "a1b", "ABC", "x9", "md5Hash", "v2Api", "", "already_snake", "a1b2c3d", "page10Size", "x12y"];
		for (const s of inputs) expect([s, after(s)]).toEqual([s, before(s)]);
		// Sanity: the case the lookbehind exists for still splits.
		expect(after("a1b")).toBe("a_1b");
	});

	it("fails loudly when the SDK text it rewrites is not there (an SDK update)", () => {
		expect(() => rewriteSdkSource(sdkFile, original.replace("(?<=[a-z])", "(?<=[a-z0-9])"))).toThrow(/dosyadev/);
	});
});

describe("the esbuild plugin", () => {
	/** Bundles an entry importing a fake dosyadev whose dist/index.js is `sdk`. */
	async function bundleWith(sdk: string) {
		const dir = mkdtempSync(join(tmpdir(), "dosya-lb-"));
		try {
			mkdirSync(join(dir, "node_modules/dosyadev/dist"), { recursive: true });
			writeFileSync(join(dir, "node_modules/dosyadev/package.json"), JSON.stringify({ name: "dosyadev", main: "dist/index.js" }));
			writeFileSync(join(dir, "node_modules/dosyadev/dist/index.js"), sdk);
			writeFileSync(join(dir, "entry.js"), 'import * as d from "dosyadev"; console.log(d);');
			return await esbuild.build({ entryPoints: [join(dir, "entry.js")], bundle: true, write: false, logLevel: "silent", plugins: [lookbehindFree()] });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	it("fails the build when an updated SDK no longer has the text it rewrites", async () => {
		await expect(bundleWith("export const camelToSnake = (s) => s.replace(/(?<=[a-z0-9])(\\d+)/g, '_$1');")).rejects.toThrow(/dosyadev/);
		await expect(bundleWith("export const camelToSnake = (s) => s;")).rejects.toThrow(/dosyadev changed/);
	});
	it("rewrites the real SDK text", async () => {
		const fn = /function camelToSnake\(str\) \{[\s\S]*?\n\}/.exec(readFileSync(sdkFile, "utf8"))![0];
		const out = await bundleWith(`${fn}\nexport { camelToSnake };`);
		expect(findLookbehinds(out.outputFiles[0].text)).toEqual([]);
	});
});

describe("built main.js", () => {
	it("has no regex lookbehind", async () => {
		const out = await esbuild.build({ ...buildOptions(true), write: false, logLevel: "silent" });
		const js = (out.outputFiles ?? []).map((f) => f.text).join("\n");
		expect(js).toContain("function camelToSnake");
		expect(findLookbehinds(js)).toEqual([]);
	}, 60_000);
});
