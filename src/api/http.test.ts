import { describe, it, expect, vi, afterEach } from "vitest";
import { makeFetch, withRetry, parseRetryAfter, MAX_TOTAL_429_WAIT_SECONDS, type RequestUrlFn } from "./http";
import { ApiError } from "./errors";

afterEach(() => vi.useRealTimers());

const resp = (status: number, over: Record<string, unknown> = {}) => ({
	status,
	headers: {} as Record<string, string>,
	text: "",
	json: null,
	arrayBuffer: new ArrayBuffer(0),
	...over,
});

describe("makeFetch", () => {
	it("maps status, headers and ArrayBuffer body", async () => {
		const seen: any[] = [];
		const ru: RequestUrlFn = async (p) => {
			seen.push(p);
			return resp(200, { headers: { "content-type": "application/octet-stream", etag: "x" }, arrayBuffer: new Uint8Array([1, 2, 3]).buffer }) as any;
		};
		const f = makeFetch(ru);
		const res = await f("https://x.test/a", { method: "PUT", headers: { "X-A": "1" }, body: new Uint8Array([9, 8]).buffer });
		expect(seen[0].throw).toBe(false);
		expect(seen[0].method).toBe("PUT");
		expect(seen[0].headers["X-A"]).toBe("1");
		expect(new Uint8Array(seen[0].body)).toEqual(new Uint8Array([9, 8]));
		expect(res.status).toBe(200);
		expect(res.headers.get("ETag")).toBe("x");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
	});
	it("204 has null body", async () => {
		const f = makeFetch((async () => resp(204)) as any);
		const res = await f("https://x.test/a");
		expect(res.status).toBe(204);
		expect(res.body).toBeNull();
	});
});

describe("withRetry", () => {
	it("waits Retry-After seconds on 429 then succeeds", async () => {
		vi.useFakeTimers();
		const e = new ApiError(429, "slow down");
		e.retryAfter = 3;
		const fn = vi.fn().mockRejectedValueOnce(e).mockResolvedValueOnce("ok");
		const p = withRetry(fn);
		await vi.advanceTimersByTimeAsync(2999);
		expect(fn).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(2);
		await expect(p).resolves.toBe("ok");
		expect(fn).toHaveBeenCalledTimes(2);
	});
	it("gives up after 5 retries", async () => {
		vi.useFakeTimers();
		const fn = vi.fn().mockRejectedValue(new ApiError(503, "down"));
		const p = withRetry(fn);
		const assertion = expect(p).rejects.toMatchObject({ status: 503 });
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		await assertion;
		expect(fn).toHaveBeenCalledTimes(6);
	});
	it("does not retry 409 or other 4xx", async () => {
		for (const s of [409, 400, 403, 404]) {
			const fn = vi.fn().mockRejectedValue(new ApiError(s, "no"));
			await expect(withRetry(fn)).rejects.toMatchObject({ status: s });
			expect(fn).toHaveBeenCalledTimes(1);
		}
	});
	it("does not retry non-ApiError", async () => {
		const fn = vi.fn().mockRejectedValue(new Error("boom"));
		await expect(withRetry(fn)).rejects.toThrow("boom");
		expect(fn).toHaveBeenCalledTimes(1);
	});
});

describe("parseRetryAfter", () => {
	it("parses seconds, HTTP-date, and treats empty/invalid as absent", () => {
		const now = Date.UTC(2026, 11, 20, 0, 0, 0);
		expect(parseRetryAfter("3", now)).toBe(3);
		expect(parseRetryAfter(new Date(now + 30_000).toUTCString(), now)).toBe(30);
		expect(parseRetryAfter(new Date(now - 30_000).toUTCString(), now)).toBe(0);
		expect(parseRetryAfter("", now)).toBeUndefined();
		expect(parseRetryAfter("   ", now)).toBeUndefined();
		expect(parseRetryAfter("soon", now)).toBeUndefined();
		expect(parseRetryAfter(undefined, now)).toBeUndefined();
	});
});

describe("withRetry Retry-After cap", () => {
	it("throws at once when the server asks for more than 60 s", async () => {
		const e = new ApiError(429, "slow");
		e.retryAfter = 3600;
		const fn = vi.fn().mockRejectedValue(e);
		await expect(withRetry(fn)).rejects.toMatchObject({ status: 429, retryAfter: 3600 });
		expect(fn).toHaveBeenCalledTimes(1);
	});
	it("waits exactly 60 s when asked for 60", async () => {
		vi.useFakeTimers();
		const e = new ApiError(429, "slow");
		e.retryAfter = 60;
		const fn = vi.fn().mockRejectedValueOnce(e).mockResolvedValueOnce("ok");
		const p = withRetry(fn);
		await vi.advanceTimersByTimeAsync(59_999);
		expect(fn).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(2);
		await expect(p).resolves.toBe("ok");
	});
	it("keeps honouring short Retry-After waits past 5 retries (a busy per-key limit)", async () => {
		vi.useFakeTimers();
		const e = new ApiError(429, "busy");
		e.retryAfter = 2;
		const fn = vi.fn();
		for (let i = 0; i < 20; i++) fn.mockRejectedValueOnce(e);
		fn.mockResolvedValueOnce("ok");
		const p = withRetry(fn);
		await vi.advanceTimersByTimeAsync(20 * 2000 + 1);
		await expect(p).resolves.toBe("ok");
		expect(fn).toHaveBeenCalledTimes(21);
	});
	it("gives up once the 429 waits would pass the total budget", async () => {
		vi.useFakeTimers();
		const e = new ApiError(429, "busy");
		e.retryAfter = 50;
		const fn = vi.fn().mockRejectedValue(e);
		const p = withRetry(fn);
		const assertion = expect(p).rejects.toMatchObject({ status: 429 });
		await vi.advanceTimersByTimeAsync(MAX_TOTAL_429_WAIT_SECONDS * 1000 + 1);
		await assertion;
		// 50 s waits fit 6 times in 300 s; the 7th would pass the budget.
		expect(fn).toHaveBeenCalledTimes(Math.floor(MAX_TOTAL_429_WAIT_SECONDS / 50) + 1);
	});
	it("Retry-After: 0 waits a second each time and still gives up within the budget", async () => {
		vi.useFakeTimers();
		const e = new ApiError(429, "busy");
		e.retryAfter = 0;
		const fn = vi.fn().mockRejectedValue(e);
		const p = withRetry(fn);
		const assertion = expect(p).rejects.toMatchObject({ status: 429 });
		await vi.advanceTimersByTimeAsync(999);
		expect(fn).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(MAX_TOTAL_429_WAIT_SECONDS * 1000);
		await assertion;
		expect(fn).toHaveBeenCalledTimes(MAX_TOTAL_429_WAIT_SECONDS + 1);
	});
	it("only429 does not retry 5xx", async () => {
		const fn = vi.fn().mockRejectedValue(new ApiError(503, "x"));
		await expect(withRetry(fn, { only429: true })).rejects.toMatchObject({ status: 503 });
		expect(fn).toHaveBeenCalledTimes(1);
	});
});
