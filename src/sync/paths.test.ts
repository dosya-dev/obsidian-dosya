import { describe, it, expect } from "vitest";
import { normalizePath, isStorableName, conflictName } from "./paths";

describe("paths", () => {
	it("nfd local path matches nfc remote path", () => {
		const nfd = "Çalışma.md".normalize("NFD");
		expect(nfd).not.toBe("Çalışma.md".normalize("NFC"));
		expect(normalizePath(nfd)).toBe("Çalışma.md".normalize("NFC"));
	});
	it("normalizes separators and edges", () => {
		expect(normalizePath("/a\\b/c.md/")).toBe("a/b/c.md");
	});
	it("normalizePath refuses ..", () => {
		expect(() => normalizePath("a/../b.md")).toThrow();
		expect(() => normalizePath("./a.md")).toThrow();
	});
	it("isStorableName", () => {
		expect(isStorableName("a:b.md")).toBe(false);
		expect(isStorableName("note .md")).toBe(true);
		expect(isStorableName("note.")).toBe(false);
		expect(isStorableName("note ")).toBe(false);
		expect(isStorableName("a\u0001b")).toBe(false);
		expect(isStorableName("a?b")).toBe(false);
		expect(isStorableName("ok.md")).toBe(true);
	});
	it("conflictName", () => {
		expect(conflictName("Daily/x.md", "iPhone", new Date(2026, 11, 20, 14, 3))).toBe(
			"Daily/x (conflict iPhone 2026-12-20 14-03).md",
		);
		expect(conflictName("x", "A", new Date(2026, 0, 5, 9, 7))).toBe("x (conflict A 2026-01-05 09-07)");
	});
	it("isStorableName rejects /", () => {
		expect(isStorableName("a/b")).toBe(false);
	});
	it("conflictName sanitises the device name", () => {
		expect(conflictName("x.md", "Fırat's Mac: 2", new Date(2026, 11, 20, 14, 3))).toBe("x (conflict Fırat's Mac- 2 2026-12-20 14-03).md");
		expect(conflictName("x.md", "a/b", new Date(2026, 11, 20, 14, 3))).toBe("x (conflict a-b 2026-12-20 14-03).md");
		expect(conflictName("x.md", "  ", new Date(2026, 11, 20, 14, 3))).toBe("x (conflict device 2026-12-20 14-03).md");
	});
});
