import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// iOS before 16.4 throws a SyntaxError on regex lookbehind when the plugin loads.
const files = (dir: string): string[] =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") && !p.endsWith(".test.ts") ? [p] : [];
	});

describe("source", () => {
	it("uses no regex lookbehind", () => {
		const bad = files(__dirname).filter((f) => {
			const src = readFileSync(f, "utf8");
			return src.includes("(?<=") || src.includes("(?<!");
		});
		expect(bad).toEqual([]);
	});
});
