import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));

describe("plugin manifest", () => {
	const manifest = read("manifest.json");
	const versions = read("versions.json");
	it("has the dosya identity and runs on mobile", () => {
		expect(manifest.id).toBe("dosya");
		expect(manifest.isDesktopOnly).toBe(false);
	});
	it("maps the version to minAppVersion in versions.json", () => {
		expect(versions[manifest.version]).toBe(manifest.minAppVersion);
	});
});
