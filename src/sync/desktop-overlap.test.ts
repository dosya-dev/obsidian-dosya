import { describe, expect, it } from "vitest";
import { desktopOverlap, findDesktopOverlap, readDesktopPairRoots, desktopConfigCandidates } from "./desktop-overlap";

describe("desktopOverlap", () => {
	it("desktopOverlap finds /Users/a/Docs for vault /Users/a/Docs/Vault", () => {
		expect(desktopOverlap("/Users/a/Docs/Vault", ["/Users/b", "/Users/a/Docs"], { caseInsensitive: false })).toBe("/Users/a/Docs");
	});
	it("the vault folder itself is a pair root", () => {
		expect(desktopOverlap("/Users/a/Docs/Vault/", ["/Users/a/Docs/Vault"], { caseInsensitive: false })).toBe("/Users/a/Docs/Vault");
	});
	it("desktopOverlap null for sibling folder /Users/a/DocsX", () => {
		expect(desktopOverlap("/Users/a/DocsX/Vault", ["/Users/a/Docs"], { caseInsensitive: false })).toBeNull();
	});
	it("case-insensitive on mac", () => {
		expect(desktopOverlap("/Users/a/docs/Vault", ["/Users/a/Docs"], { caseInsensitive: true })).toBe("/Users/a/Docs");
		expect(desktopOverlap("/Users/a/docs/Vault", ["/Users/a/Docs"], { caseInsensitive: false })).toBeNull();
	});
	it("windows separators and drive letter case", () => {
		expect(desktopOverlap("c:\\Users\\a\\Docs\\Vault", ["C:\\Users\\a\\Docs\\"], { caseInsensitive: true })).toBe("C:\\Users\\a\\Docs\\");
	});
	it("nfd and nfc paths compare equal", () => {
		expect(desktopOverlap("/Users/a/C\u0327al\u0131s\u0327ma/Vault", ["/Users/a/\u00c7al\u0131\u015fma"], { caseInsensitive: false })).toBe("/Users/a/\u00c7al\u0131\u015fma");
	});
	it("a pair inside the vault: /Users/a/Vault/Sub for vault /Users/a/Vault", () => {
		expect(desktopOverlap("/Users/a/Vault", ["/Users/a/Vault/Sub"], { caseInsensitive: false })).toBe("/Users/a/Vault/Sub");
		expect(findDesktopOverlap("/Users/a/Vault", ["/Users/a/Vault/Sub"], { caseInsensitive: false })).toEqual({ root: "/Users/a/Vault/Sub", kind: "inside" });
		expect(findDesktopOverlap("/Users/a/Vault", ["/Users/a/Vault"], { caseInsensitive: false })).toEqual({ root: "/Users/a/Vault", kind: "contains" });
		expect(desktopOverlap("/Users/a/Vault", ["/Users/a/VaultX/Sub"], { caseInsensitive: false })).toBeNull();
	});
	it("a containing pair wins over one inside", () => {
		expect(findDesktopOverlap("/Users/a/Vault", ["/Users/a/Vault/Sub", "/Users/a"], { caseInsensitive: false })).toEqual({ root: "/Users/a", kind: "contains" });
	});
	it("ignores empty roots", () => {
		expect(desktopOverlap("/Users/a/Vault", ["", "/"], { caseInsensitive: false })).toBeNull();
	});
});

describe("readDesktopPairRoots", () => {
	const fs = (files: Record<string, string>) => ({ readFile: async (p: string) => { if (p in files) return files[p]; throw new Error("ENOENT"); } });
	it("reads localPath values from the macOS sync config", async () => {
		const file = "/Users/a/Library/Application Support/dosya/sync/sync-config.json";
		const roots = await readDesktopPairRoots({
			isDesktop: true, platform: "darwin", home: "/Users/a", env: {},
			...fs({ [file]: JSON.stringify({ pairs: [{ localPath: "/Users/a/Docs" }, { localPath: 3 }, {}] }) }),
		});
		expect(roots).toEqual(["/Users/a/Docs"]);
	});
	it("not desktop → []", async () => {
		expect(await readDesktopPairRoots({ isDesktop: false, platform: "darwin", home: "/h", env: {}, readFile: async () => "{}" })).toEqual([]);
	});
	it("missing or corrupt file → []", async () => {
		expect(await readDesktopPairRoots({ isDesktop: true, platform: "linux", home: "/h", env: {}, readFile: async () => "{not json" })).toEqual([]);
		expect(await readDesktopPairRoots({ isDesktop: true, platform: "linux", home: "/h", env: {}, ...fs({}) })).toEqual([]);
	});
	it("candidate paths per platform", () => {
		expect(desktopConfigCandidates("win32", "C:\\Users\\a", { APPDATA: "C:\\Users\\a\\AppData\\Roaming" })).toContain("C:\\Users\\a\\AppData\\Roaming/dosya/sync/sync-config.json");
		expect(desktopConfigCandidates("linux", "/home/a", {})).toContain("/home/a/.config/dosya/sync/sync-config.json");
		expect(desktopConfigCandidates("linux", "/home/a", { XDG_CONFIG_HOME: "/x" })).toContain("/x/dosya/sync/sync-config.json");
		expect(desktopConfigCandidates("darwin", "/Users/a", {})).toEqual(["/Users/a/Library/Application Support/dosya/sync/sync-config.json"]);
		// Never another app's sandbox container: macOS would ask "access data from other apps".
		for (const plat of ["darwin", "win32", "linux"]) expect(desktopConfigCandidates(plat, "/Users/a", {}).join("\n")).not.toMatch(/Library\/Containers/);
	});
});
