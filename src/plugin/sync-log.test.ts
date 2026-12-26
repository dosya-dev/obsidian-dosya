import { describe, expect, it } from "vitest";
import { ConflictList, SyncLog } from "./sync-log";

describe("SyncLog / ConflictList", () => {
	it("keeps the newest max entries", () => {
		const l = new SyncLog(2);
		let changes = 0;
		l.onChange(() => changes++);
		for (const p of ["a", "b", "c"]) l.add({ at: 1, kind: "upload", path: p });
		expect(l.entries().map((e) => e.path)).toEqual(["b", "c"]);
		expect(changes).toBe(3);
	});
	it("conflicts dedupe", () => {
		const c = new ConflictList();
		c.add(["a.md", "b.md"]);
		c.add(["a.md"]);
		expect(c.list()).toEqual(["a.md", "b.md"]);
		c.clear();
		expect(c.list()).toEqual([]);
	});
});
