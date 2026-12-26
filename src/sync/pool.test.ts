import { describe, expect, it } from "vitest";
import { runPool } from "./pool";

const tick = () => new Promise((r) => setTimeout(r, 2));

describe("runPool solo lane", () => {
	it("runs at most one solo item at a time, while the other slots keep working", async () => {
		const items = ["big1", "big2", "big3", "s1", "s2", "s3"];
		let soloNow = 0;
		let soloMax = 0;
		let max = 0;
		let now = 0;
		const order: string[] = [];
		await runPool(items, 4, (x) => x, async (x) => {
			now++;
			max = Math.max(max, now);
			const solo = x.startsWith("big");
			if (solo) soloMax = Math.max(soloMax, ++soloNow);
			order.push(x);
			await tick();
			if (solo) soloNow--;
			now--;
		}, undefined, { solo: (x) => x.startsWith("big") });
		expect(soloMax).toBe(1);
		expect(max).toBeLessThanOrEqual(4);
		// Small items did not wait for the big ones.
		expect(order.slice(0, 4)).toEqual(["big1", "s1", "s2", "s3"]);
	});
	it("without the option, solo-looking items run together as before", async () => {
		let now = 0;
		let max = 0;
		await runPool(["a", "b", "c"], 4, (x) => x, async () => {
			max = Math.max(max, ++now);
			await tick();
			now--;
		});
		expect(max).toBe(3);
	});
});
