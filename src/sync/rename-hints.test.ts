import { describe, expect, it } from "vitest";
import { appliedEntries, liveRenames } from "./rename-hints";

const r = (from: string, to: string) => ({ from, to });

describe("liveRenames: drop pending renames that can no longer apply", () => {
	const has = (xs: string[]) => (p: string) => xs.includes(p);
	it("drops one whose from has no base and is not in the vault", () => {
		expect(liveRenames([r("A", "B"), r("B", "C")], has(["B"]), has(["C"]))).toEqual([r("B", "C")]);
	});
	it("keeps one whose from still has a base", () => {
		expect(liveRenames([r("A", "B")], has(["A"]), has(["B"]))).toEqual([r("A", "B")]);
	});
	it("keeps one whose from is still in the vault", () => {
		expect(liveRenames([r("A", "B")], has([]), has(["A", "B"]))).toEqual([r("A", "B")]);
	});
	it("keeps the later links of a chain whose head has a base", () => {
		expect(liveRenames([r("A", "B"), r("B", "C")], has(["A"]), has(["C"]))).toEqual([r("A", "B"), r("B", "C")]);
	});
});

describe("appliedEntries: the pending entries an applied rename consumed", () => {
	it("a collapsed chain consumes every link", () => {
		expect(appliedEntries([r("A", "B"), r("x", "y"), r("B", "C")], "A", "C")).toEqual([r("A", "B"), r("B", "C")]);
	});
	it("a chain applied from its second link consumes only that link", () => {
		expect(appliedEntries([r("A", "B"), r("B", "C")], "B", "C")).toEqual([r("B", "C")]);
	});
	it("a rename found by hash consumes nothing", () => {
		expect(appliedEntries([r("A", "B")], "Q", "Z")).toEqual([]);
	});
});
