import { describe, expect, it } from "vitest";
import { RunNotices, Throttle } from "./throttle";

describe("Throttle", () => {
	it("allows once per window", () => {
		const th = new Throttle(60_000);
		expect(th.take(0)).toBe(true);
		expect(th.take(59_999)).toBe(false);
		expect(th.take(60_000)).toBe(true);
	});
});

describe("RunNotices", () => {
	const ok = { conflicts: [] as string[], errors: [] as { path: string; message: string }[] };
	const withConflicts = (n: number) => ({ ...ok, conflicts: Array.from({ length: n }, (_, i) => `c${i}.md`) });
	const withErrors = (n: number) => ({ ...ok, errors: Array.from({ length: n }, (_, i) => ({ path: `e${i}`, message: "x" })) });
	it("says nothing for a clean run", () => {
		expect(new RunNotices().after(ok, false, 0)).toEqual([]);
	});
	it("shows conflicts and errors at most once per 10 minutes per kind on automatic runs", () => {
		const n = new RunNotices();
		expect(n.after(withConflicts(2), false, 0)).toEqual([{ kind: "conflicts", count: 2 }]);
		expect(n.after(withConflicts(1), false, 9 * 60_000)).toEqual([]);
		// The other kind has its own clock.
		expect(n.after(withErrors(3), false, 9 * 60_000)).toEqual([{ kind: "errors", count: 3 }]);
		expect(n.after(withConflicts(1), false, 10 * 60_000)).toEqual([{ kind: "conflicts", count: 1 }]);
	});
	it("always shows them after a manual sync", () => {
		const n = new RunNotices();
		n.after(withErrors(1), false, 0);
		expect(n.after({ ...withConflicts(1), errors: withErrors(1).errors }, true, 1)).toEqual([
			{ kind: "conflicts", count: 1 },
			{ kind: "errors", count: 1 },
		]);
	});
});

describe("resume trigger throttle", () => {
	it("is once per 60 s", async () => {
		const { RESUME_EVERY_MS } = await import("./throttle");
		expect(RESUME_EVERY_MS).toBe(60_000);
		const th = new Throttle(RESUME_EVERY_MS);
		expect([th.take(0), th.take(30_000), th.take(61_000)]).toEqual([true, false, true]);
	});
});
