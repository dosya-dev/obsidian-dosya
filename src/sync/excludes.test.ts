import { describe, expect, it } from "vitest";
import { makeExcluder } from "./excludes";

const base = { configDir: ".obsidian", syncConfigDir: false, patterns: [] as string[] };

describe("makeExcluder", () => {
	it("always drops workspace.json and friends", () => {
		for (const sync of [false, true]) {
			const ex = makeExcluder({ ...base, syncConfigDir: sync });
			expect(ex(".obsidian/workspace.json")).toBe(true);
			expect(ex(".obsidian/workspace-mobile.json")).toBe(true);
			expect(ex(".obsidian/plugins/dosya/sync-state.json")).toBe(true);
			expect(ex(".trash/a.md")).toBe(true);
			expect(ex(".git/HEAD")).toBe(true);
			expect(ex("Notes/.DS_Store")).toBe(true);
			expect(ex("Notes/a.md")).toBe(false);
		}
	});
	it("drops .obsidian/** when syncConfigDir false and keeps it when true", () => {
		expect(makeExcluder(base)(".obsidian/app.json")).toBe(true);
		expect(makeExcluder({ ...base, syncConfigDir: true })(".obsidian/app.json")).toBe(false);
	});
	it("honours a custom configDir", () => {
		const ex = makeExcluder({ ...base, configDir: ".config-x" });
		expect(ex(".config-x/app.json")).toBe(true);
		expect(ex(".config-x/workspace.json")).toBe(true);
		expect(ex(".obsidian/app.json")).toBe(false);
	});
	it("excludes .trash only at the vault root", () => {
		expect(makeExcluder(base)("Projects/.trash/a.md")).toBe(false);
	});
	it('user pattern "Private/**" excluded', () => {
		const ex = makeExcluder({ ...base, patterns: ["Private/**", "*.tmp"] });
		expect(ex("Private/secret.md")).toBe(true);
		expect(ex("Private/.hidden/x.md")).toBe(true);
		expect(ex("a.tmp")).toBe(true);
		expect(ex("Public/a.md")).toBe(false);
	});
	it('the settings example "**/*.tmp" reaches into folders, "*.tmp" only the vault root', () => {
		const ex = makeExcluder({ ...base, patterns: ["**/*.tmp"] });
		expect(ex("a.tmp")).toBe(true);
		expect(ex("Notes/Deep/a.tmp")).toBe(true);
		expect(makeExcluder({ ...base, patterns: ["*.tmp"] })("Notes/a.tmp")).toBe(false);
	});
	it("always excludes the dosya plugin folder, but not other plugins", () => {
		const ex = makeExcluder({ ...base, syncConfigDir: true });
		expect(ex(".obsidian/plugins/dosya/data.json")).toBe(true);
		expect(ex(".obsidian/plugins/dosya/sync-state.json")).toBe(true);
		expect(ex(".obsidian/plugins/other/data.json")).toBe(false);
	});
});
