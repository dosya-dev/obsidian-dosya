import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishActiveRun, settleWithin, waitForPreviousRun } from "./lifecycle";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("instance hand-over", () => {
	it("a new instance waits for the old instance's run and save", async () => {
		let finish!: () => void;
		const h = publishActiveRun(new Promise<void>((r) => (finish = r)));
		let waited = false;
		const w = waitForPreviousRun(10_000).then(() => (waited = true));
		await vi.advanceTimersByTimeAsync(1000);
		expect(waited).toBe(false);
		finish();
		await w;
		expect(waited).toBe(true);
		expect(h.superseded()).toBe(false);
		// Cleared once done.
		await expect(waitForPreviousRun(1)).resolves.toBeUndefined();
	});
	it("the wait is bounded; on timeout the old instance is superseded", async () => {
		const h = publishActiveRun(new Promise<void>(() => {}));
		let waited = false;
		const w = waitForPreviousRun(10_000).then(() => (waited = true));
		await vi.advanceTimersByTimeAsync(10_000);
		await w;
		expect(waited).toBe(true);
		expect(h.superseded()).toBe(true);
		// The stale entry is gone: the next wait returns at once.
		let again = false;
		void waitForPreviousRun(10_000).then(() => (again = true));
		await vi.advanceTimersByTimeAsync(0);
		expect(again).toBe(true);
		await expect(settleWithin(Promise.reject(new Error("x")), 5)).resolves.toBe(true);
	});
});
